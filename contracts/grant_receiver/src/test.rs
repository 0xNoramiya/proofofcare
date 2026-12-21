extern crate std;

use soroban_sdk::{
    contract, contractimpl,
    testutils::{Address as _, MuxedAddress as _},
    token, Address, Bytes, Env, MuxedAddress,
};
use std::vec::Vec;

use crate::{Error, GrantReceiver, GrantReceiverClient};

/// Plays Circle's MessageTransmitter: mints a fixed amount to the caller.
#[contract]
struct MockTransmitter;

#[contractimpl]
impl MockTransmitter {
    pub fn __constructor(env: Env, token: Address, amount: i128) {
        env.storage().instance().set(&0u32, &token);
        env.storage().instance().set(&1u32, &amount);
    }

    pub fn receive_message(
        env: Env,
        caller: Address,
        _message: Bytes,
        _attestation: Bytes,
    ) -> bool {
        let token: Address = env.storage().instance().get(&0u32).unwrap();
        let amount: i128 = env.storage().instance().get(&1u32).unwrap();
        if amount > 0 {
            token::StellarAssetClient::new(&env, &token).mint(&caller, &amount);
        }
        true
    }
}

#[contract]
struct Program;

#[contractimpl]
impl Program {
    pub fn noop() {}
}

struct Setup {
    env: Env,
    receiver: GrantReceiverClient<'static>,
    usdc: Address,
    program: Address,
}

fn setup(minted: i128) -> Setup {
    let env = Env::default();
    env.mock_all_auths_allowing_non_root_auth();
    let usdc = env
        .register_stellar_asset_contract_v2(Address::generate(&env))
        .address();
    let transmitter = env.register(MockTransmitter, (usdc.clone(), minted));
    let program = env.register(Program, ());
    let receiver = env.register(GrantReceiver, (transmitter, usdc.clone(), program.clone()));
    Setup {
        receiver: GrantReceiverClient::new(&env, &receiver),
        env,
        usdc,
        program,
    }
}

fn strkey(address: &MuxedAddress) -> Vec<u8> {
    let s = address.to_strkey();
    let mut buf = std::vec![0u8; s.len() as usize];
    s.copy_into_slice(&mut buf);
    buf
}

/// A CCTP v2 message from domain 26 whose hook data names `recipient`.
fn message(env: &Env, version: u32, recipient: &[u8]) -> Bytes {
    let mut m = std::vec![0u8; 148 + 228];
    m[0..4].copy_from_slice(&1u32.to_be_bytes());
    m[4..8].copy_from_slice(&26u32.to_be_bytes());
    m[8..12].copy_from_slice(&27u32.to_be_bytes());
    m.extend_from_slice(&[0u8; 24]);
    m.extend_from_slice(&version.to_be_bytes());
    m.extend_from_slice(&(recipient.len() as u32).to_be_bytes());
    m.extend_from_slice(recipient);
    Bytes::from_slice(env, &m)
}

fn attestation(env: &Env) -> Bytes {
    Bytes::from_slice(env, &[1u8; 65])
}

#[test]
fn a_mint_is_forwarded_to_the_grant_address() {
    let s = setup(50_000_000);
    let grant = MuxedAddress::new(s.program.clone(), 7);
    let (id, amount) = s
        .receiver
        .receive(&message(&s.env, 0, &strkey(&grant)), &attestation(&s.env));
    assert_eq!((id, amount), (7, 50_000_000));
    let usdc = token::TokenClient::new(&s.env, &s.usdc);
    assert_eq!(usdc.balance(&s.program), 50_000_000);
    assert_eq!(usdc.balance(&s.receiver.address), 0);
    assert!(strkey(&grant).starts_with(b"W"));
}

#[test]
fn only_the_programs_grant_addresses_are_accepted() {
    let s = setup(50_000_000);
    let elsewhere = MuxedAddress::new(Address::generate(&s.env), 7);
    let muxed_account = MuxedAddress::generate(&s.env);
    let plain_program = MuxedAddress::from(s.program.clone());
    for to in [elsewhere, muxed_account, plain_program] {
        let result = s
            .receiver
            .try_receive(&message(&s.env, 0, &strkey(&to)), &attestation(&s.env));
        assert_eq!(result, Err(Ok(Error::NotAGrantAddress.into())));
    }
}

#[test]
fn malformed_hook_data_is_refused() {
    let s = setup(50_000_000);
    let grant = strkey(&MuxedAddress::new(s.program.clone(), 7));
    let bad_version = s
        .receiver
        .try_receive(&message(&s.env, 1, &grant), &attestation(&s.env));
    assert_eq!(bad_version, Err(Ok(Error::InvalidHookVersion.into())));

    let mut truncated = message(&s.env, 0, &grant);
    truncated = truncated.slice(0..truncated.len() - 1);
    let short = s.receiver.try_receive(&truncated, &attestation(&s.env));
    assert_eq!(short, Err(Ok(Error::HookDataTooShort.into())));

    let tiny = Bytes::from_slice(&s.env, &[0u8; 100]);
    assert_eq!(
        s.receiver.try_receive(&tiny, &attestation(&s.env)),
        Err(Ok(Error::InvalidMessage.into()))
    );
}

#[test]
fn nothing_minted_means_nothing_forwarded() {
    let s = setup(0);
    let grant = strkey(&MuxedAddress::new(s.program.clone(), 7));
    let result = s
        .receiver
        .try_receive(&message(&s.env, 0, &grant), &attestation(&s.env));
    assert_eq!(result, Err(Ok(Error::NoTokensMinted.into())));
}
