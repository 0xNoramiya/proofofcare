//! The `p256` crate plays the card: it signs `authData || sha256(clientDataJSON)`
//! exactly like a security key, over the payload the host asks the account to
//! authorize.
extern crate std;

use super::*;
use p256::ecdsa::{signature::Signer, Signature, SigningKey};
use sha2::{Digest, Sha256};
use soroban_sdk::{Address, IntoVal, Val};
use std::{format, string::String, vec::Vec as StdVec};

const RP_ID: &str = "localhost";

fn sha256(data: &[u8]) -> [u8; 32] {
    Sha256::digest(data).into()
}

fn card(seed: u8) -> SigningKey {
    let mut bytes = [seed; 32];
    bytes[0] = 0x01;
    SigningKey::from_slice(&bytes).unwrap()
}

fn pubkey_of(env: &Env, card: &SigningKey) -> BytesN<65> {
    let point = card.verifying_key().to_encoded_point(false);
    BytesN::from_array(env, point.as_bytes().try_into().unwrap())
}

fn b64url(bytes: &[u8; 32]) -> String {
    String::from_utf8(proof_webauthn::b64::encode_32(bytes).to_vec()).unwrap()
}

fn deploy(env: &Env, key: &SigningKey) -> Address {
    env.register(
        CardAccount,
        (
            BytesN::from_array(env, &sha256(RP_ID.as_bytes())),
            pubkey_of(env, key),
            Bytes::from_array(env, &[7; 16]),
        ),
    )
}

/// An assertion over `challenge` with the given RP ID, flags and counter.
fn assertion(
    env: &Env,
    key: &SigningKey,
    challenge: &[u8; 32],
    rp_id: &str,
    flags: u8,
    counter: u32,
) -> CardSignature {
    let mut auth_data = StdVec::from(sha256(rp_id.as_bytes()));
    auth_data.push(flags);
    auth_data.extend_from_slice(&counter.to_be_bytes());
    let client_data = format!(
        r#"{{"type":"webauthn.get","challenge":"{}","origin":"http://localhost:8787","crossOrigin":false}}"#,
        b64url(challenge)
    );
    let mut message = auth_data.clone();
    message.extend_from_slice(&sha256(client_data.as_bytes()));
    let sig: Signature = key.sign(&message);
    let sig = sig.normalize_s().unwrap_or(sig);
    CardSignature {
        authenticator_data: Bytes::from_slice(env, &auth_data),
        client_data_json: Bytes::from_slice(env, client_data.as_bytes()),
        signature: BytesN::from_array(env, &sig.to_bytes().into()),
    }
}

fn check(
    env: &Env,
    account: &Address,
    payload: &[u8; 32],
    sig: CardSignature,
) -> Result<(), Error> {
    let sig: Val = sig.into_val(env);
    env.try_invoke_contract_check_auth::<Error>(
        account,
        &BytesN::from_array(env, payload),
        sig,
        &Vec::new(env),
    )
    .map_err(|e| e.unwrap())
}

#[test]
fn a_tap_over_the_payload_authorizes() {
    let env = Env::default();
    let key = card(3);
    let account = deploy(&env, &key);
    let payload = [9u8; 32];
    let sig = assertion(&env, &key, &payload, RP_ID, 0x01, 5);
    assert_eq!(check(&env, &account, &payload, sig), Ok(()));
    let stored = CardAccountClient::new(&env, &account).card();
    assert_eq!(stored.counter, 5);
    assert_eq!(stored.pubkey, pubkey_of(&env, &key));
}

#[test]
fn a_tap_over_another_payload_is_refused() {
    let env = Env::default();
    let key = card(3);
    let account = deploy(&env, &key);
    let sig = assertion(&env, &key, &[1u8; 32], RP_ID, 0x01, 1);
    assert_eq!(
        check(&env, &account, &[2u8; 32], sig),
        Err(Error::BadClientData)
    );
}

#[test]
fn rp_id_presence_and_counter_are_checked() {
    let env = Env::default();
    let key = card(3);
    let account = deploy(&env, &key);
    let payload = [4u8; 32];
    let other_site = assertion(&env, &key, &payload, "example.com", 0x01, 1);
    assert_eq!(
        check(&env, &account, &payload, other_site),
        Err(Error::BadRpId)
    );
    let no_touch = assertion(&env, &key, &payload, RP_ID, 0x00, 1);
    assert_eq!(
        check(&env, &account, &payload, no_touch),
        Err(Error::UserNotPresent)
    );
    let first = assertion(&env, &key, &payload, RP_ID, 0x01, 8);
    assert_eq!(check(&env, &account, &payload, first), Ok(()));
    let older = assertion(&env, &key, &payload, RP_ID, 0x01, 8);
    assert_eq!(
        check(&env, &account, &payload, older),
        Err(Error::CounterNotIncreasing)
    );
}

#[test]
#[should_panic]
fn another_cards_signature_is_refused() {
    let env = Env::default();
    let account = deploy(&env, &card(3));
    let payload = [5u8; 32];
    let sig = assertion(&env, &card(4), &payload, RP_ID, 0x01, 1);
    // An invalid P-256 signature aborts in the host.
    let _ = check(&env, &account, &payload, sig);
}

#[test]
#[should_panic]
fn the_constructor_refuses_a_compressed_key() {
    let env = Env::default();
    let mut key = [2u8; 65];
    key[0] = 0x02;
    env.register(
        CardAccount,
        (
            BytesN::from_array(&env, &[0u8; 32]),
            BytesN::from_array(&env, &key),
            Bytes::new(&env),
        ),
    );
}
