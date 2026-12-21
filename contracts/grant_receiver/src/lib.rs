//! Receives USDC that Circle's CCTP mints on Stellar and forwards it to a
//! grant's deposit address: the program's contract address muxed with the
//! grant ID (a W... address, Protocol 30).
//!
//! A burn on another chain names this contract as both `mintRecipient` and
//! `destinationCaller`, and carries the deposit address in its hook data, in
//! the layout of Circle's CctpForwarder: 24 reserved bytes, a u32 version (0),
//! a u32 length, then the strkey as text. Circle's deployed forwarder parses
//! the strkey with an SDK that predates muxed contract addresses and rejects
//! W addresses, so this contract plays its part for grant deposits.
//!
//! `receive` calls the MessageTransmitter, which checks Circle's attestation
//! and has the TokenMessengerMinter mint to this contract, then moves exactly
//! the minted amount on. Only the program's own grant addresses are accepted
//! as recipients.
#![no_std]

use soroban_sdk::{
    contract, contractclient, contracterror, contractevent, contractimpl, contracttype,
    panic_with_error, token, Address, Bytes, Env, MuxedAddress,
};

#[cfg(test)]
mod test;

/// CCTP v2 message layout: the burn message body starts at byte 148 and its
/// hook data at byte 228 of the body.
const MESSAGE_BODY_INDEX: u32 = 148;
const HOOK_DATA_INDEX: u32 = 228;
const SOURCE_DOMAIN_INDEX: u32 = 4;
/// Hook data: 24 reserved bytes, version, strkey length, strkey.
const HOOK_VERSION_INDEX: u32 = 24;
const HOOK_LENGTH_INDEX: u32 = 28;
const HOOK_RECIPIENT_INDEX: u32 = 32;
const HOOK_VERSION: u32 = 0;
const TTL_THRESHOLD: u32 = 17_280 * 7;
const TTL_EXTEND: u32 = 17_280 * 30;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Error {
    /// The message is too short to hold a burn message with hook data.
    InvalidMessage = 1,
    /// The hook data is too short for its header or its recipient.
    HookDataTooShort = 2,
    /// The hook data version is not 0.
    InvalidHookVersion = 3,
    /// The recipient is not one of this program's grant addresses.
    NotAGrantAddress = 4,
    /// The MessageTransmitter minted nothing to this contract.
    NoTokensMinted = 5,
}

#[contracttype]
enum DataKey {
    MessageTransmitter,
    Token,
    Program,
}

/// The receiving side of Circle's MessageTransmitter.
#[contractclient(name = "MessageTransmitterClient")]
pub trait MessageTransmitter {
    fn receive_message(env: Env, caller: Address, message: Bytes, attestation: Bytes) -> bool;
}

/// USDC from another chain reached a grant's deposit address.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct GrantFunded {
    #[topic]
    pub grant: u64,
    pub amount: i128,
    pub source_domain: u32,
}

#[contract]
pub struct GrantReceiver;

fn read_u32(env: &Env, bytes: &Bytes, at: u32, error: Error) -> u32 {
    if bytes.len() < at + 4 {
        panic_with_error!(env, error);
    }
    let mut buf = [0u8; 4];
    bytes.slice(at..at + 4).copy_into_slice(&mut buf);
    u32::from_be_bytes(buf)
}

fn instance<V: soroban_sdk::TryFromVal<Env, soroban_sdk::Val>>(env: &Env, key: DataKey) -> V {
    env.storage().instance().get(&key).unwrap()
}

#[contractimpl]
impl GrantReceiver {
    pub fn __constructor(env: Env, message_transmitter: Address, token: Address, program: Address) {
        let storage = env.storage().instance();
        storage.set(&DataKey::MessageTransmitter, &message_transmitter);
        storage.set(&DataKey::Token, &token);
        storage.set(&DataKey::Program, &program);
    }

    /// Receives a CCTP message and forwards the minted tokens to the grant
    /// address in its hook data. Anyone can call it: the attestation is what
    /// authorizes the mint. Returns the grant ID and the amount forwarded.
    pub fn receive(env: Env, message: Bytes, attestation: Bytes) -> (u64, i128) {
        env.storage()
            .instance()
            .extend_ttl(TTL_THRESHOLD, TTL_EXTEND);
        let hook_start = MESSAGE_BODY_INDEX + HOOK_DATA_INDEX;
        if message.len() < hook_start {
            panic_with_error!(&env, Error::InvalidMessage);
        }
        let source_domain = read_u32(&env, &message, SOURCE_DOMAIN_INDEX, Error::InvalidMessage);
        let hook = message.slice(hook_start..);
        if read_u32(&env, &hook, HOOK_VERSION_INDEX, Error::HookDataTooShort) != HOOK_VERSION {
            panic_with_error!(&env, Error::InvalidHookVersion);
        }
        let length = read_u32(&env, &hook, HOOK_LENGTH_INDEX, Error::HookDataTooShort);
        let end = HOOK_RECIPIENT_INDEX
            .checked_add(length)
            .filter(|end| *end <= hook.len())
            .unwrap_or_else(|| panic_with_error!(&env, Error::HookDataTooShort));
        let to = MuxedAddress::from_string_bytes(&hook.slice(HOOK_RECIPIENT_INDEX..end));
        let program: Address = instance(&env, DataKey::Program);
        let grant = match to.id() {
            Some(id) if to.address() == program => id,
            _ => panic_with_error!(&env, Error::NotAGrantAddress),
        };

        let token = token::TokenClient::new(&env, &instance::<Address>(&env, DataKey::Token));
        let this = env.current_contract_address();
        let before = token.balance(&this);
        MessageTransmitterClient::new(&env, &instance(&env, DataKey::MessageTransmitter))
            .receive_message(&this, &message, &attestation);
        let amount = token.balance(&this) - before;
        if amount <= 0 {
            panic_with_error!(&env, Error::NoTokensMinted);
        }
        token.transfer(&this, &to, &amount);
        GrantFunded {
            grant,
            amount,
            source_domain,
        }
        .publish(&env);
        (grant, amount)
    }

    pub fn program(env: Env) -> Address {
        instance(&env, DataKey::Program)
    }

    pub fn token(env: Env) -> Address {
        instance(&env, DataKey::Token)
    }

    pub fn message_transmitter(env: Env) -> Address {
        instance(&env, DataKey::MessageTransmitter)
    }
}
