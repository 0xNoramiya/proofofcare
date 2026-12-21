//! A FIDO2 card or security key as a Stellar account.
//!
//! `__check_auth` accepts one WebAuthn assertion whose challenge is the
//! authorization payload the network asks this account to sign. The checks are
//! the same as for a patient's card in `care_program`: RP ID, user presence,
//! client data, counter, P-256 signature. A `patient_account` delegates to
//! card accounts like this one, so a caregiver's tap can authorize a visit.
#![no_std]

use soroban_sdk::{
    auth::{Context, CustomAccountInterface},
    contract, contracterror, contractimpl, contracttype,
    crypto::Hash,
    panic_with_error, Bytes, BytesN, Env, Vec,
};

const DAY_IN_LEDGERS: u32 = 17_280;
const INSTANCE_BUMP_THRESHOLD: u32 = 30 * DAY_IN_LEDGERS;
const INSTANCE_BUMP_TO: u32 = 120 * DAY_IN_LEDGERS;

/// Error codes match `care_program`'s for the same checks.
#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    BadRpId = 4,
    UserNotPresent = 5,
    BadClientData = 6,
    CounterNotIncreasing = 7,
    InvalidPublicKey = 9,
}

/// One WebAuthn assertion over the authorization payload.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CardSignature {
    pub authenticator_data: Bytes,
    pub client_data_json: Bytes,
    /// Compact r || s, low-S.
    pub signature: BytesN<64>,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Card {
    /// sha256 of the WebAuthn RP ID the card's credential was made for.
    pub rp_id_hash: BytesN<32>,
    /// SEC1 uncompressed P-256 public key: 0x04 || x || y.
    pub pubkey: BytesN<65>,
    /// WebAuthn credential ID, so clients can build `allowCredentials`.
    pub cred_id: Bytes,
    /// Highest non-zero signature counter seen so far.
    pub counter: u32,
}

#[contracttype]
enum DataKey {
    Card,
}

#[contract]
pub struct CardAccount;

#[contractimpl]
impl CardAccount {
    pub fn __constructor(env: Env, rp_id_hash: BytesN<32>, pubkey: BytesN<65>, cred_id: Bytes) {
        if pubkey.get_unchecked(0) != 0x04 {
            panic_with_error!(&env, Error::InvalidPublicKey);
        }
        let card = Card {
            rp_id_hash,
            pubkey,
            cred_id,
            counter: 0,
        };
        env.storage().instance().set(&DataKey::Card, &card);
        bump(&env);
    }

    pub fn card(env: Env) -> Card {
        env.storage().instance().get(&DataKey::Card).unwrap()
    }
}

#[contractimpl]
impl CustomAccountInterface for CardAccount {
    type Signature = CardSignature;
    type Error = Error;

    fn __check_auth(
        env: Env,
        signature_payload: Hash<32>,
        signature: CardSignature,
        _auth_contexts: Vec<Context>,
    ) -> Result<(), Error> {
        let mut card = Self::card(env.clone());
        let advanced = proof_webauthn::verify(
            &env,
            &card.rp_id_hash,
            &card.pubkey,
            &mut card.counter,
            &signature_payload.to_bytes(),
            &signature.authenticator_data,
            &signature.client_data_json,
            &signature.signature,
        )
        .map_err(|failure| match failure {
            proof_webauthn::Failure::BadRpId => Error::BadRpId,
            proof_webauthn::Failure::UserNotPresent => Error::UserNotPresent,
            proof_webauthn::Failure::BadClientData => Error::BadClientData,
            proof_webauthn::Failure::CounterNotIncreasing => Error::CounterNotIncreasing,
        })?;
        if advanced {
            env.storage().instance().set(&DataKey::Card, &card);
        }
        bump(&env);
        Ok(())
    }
}

fn bump(env: &Env) {
    env.storage()
        .instance()
        .extend_ttl(INSTANCE_BUMP_THRESHOLD, INSTANCE_BUMP_TO);
}

#[cfg(test)]
mod test;
