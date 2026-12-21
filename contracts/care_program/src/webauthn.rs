//! WebAuthn assertion checks shared by every path that accepts a card tap:
//! a paid visit and an audit possession check.

use crate::{b64, Error, PatientRecord};
use soroban_sdk::{Bytes, BytesN, Env};

/// `clientDataJSON` must start with exactly these bytes, then the base64url
/// challenge, then a closing quote. Anything after that is ignored.
const CLIENT_DATA_PREFIX: &[u8; 36] = br#"{"type":"webauthn.get","challenge":""#;
const CLIENT_DATA_HEAD_LEN: usize = CLIENT_DATA_PREFIX.len() + b64::ENCODED_LEN + 1;

/// authenticatorData layout: rpIdHash (32) || flags (1) || signCount (4, big-endian).
const AUTH_DATA_MIN_LEN: u32 = 37;
const FLAG_USER_PRESENT: u8 = 0x01;

/// Verifies one assertion from the enrolled card over `challenge`.
///
/// Checks run in this order, each with its own error: RP ID hash, user
/// presence, client data, signature counter, then the P-256 signature (which
/// aborts the transaction if invalid). On success `record.counter` holds the
/// new counter in memory; the return value says whether it advanced, so the
/// caller knows to store the record.
pub(crate) fn verify(
    env: &Env,
    rp_id_hash: &BytesN<32>,
    record: &mut PatientRecord,
    challenge: &BytesN<32>,
    auth_data: &Bytes,
    client_data_json: &Bytes,
    sig: &BytesN<64>,
) -> Result<bool, Error> {
    // RP ID: the assertion was made for our relying party.
    if auth_data.len() < AUTH_DATA_MIN_LEN || auth_data.slice(0..32) != Bytes::from(rp_id_hash) {
        return Err(Error::BadRpId);
    }

    // User present (the card was tapped or the key touched). UV is deliberately
    // not required: Android cannot do user verification over NFC.
    if auth_data.get_unchecked(32) & FLAG_USER_PRESENT == 0 {
        return Err(Error::UserNotPresent);
    }

    // clientDataJSON is a webauthn.get over exactly this challenge.
    if !client_data_matches(env, client_data_json, challenge) {
        return Err(Error::BadClientData);
    }

    // Signature counter must increase when the authenticator uses one.
    let counter = u32::from_be_bytes([
        auth_data.get_unchecked(33),
        auth_data.get_unchecked(34),
        auth_data.get_unchecked(35),
        auth_data.get_unchecked(36),
    ]);
    let advanced = counter > 0;
    if advanced {
        if counter <= record.counter {
            return Err(Error::CounterNotIncreasing);
        }
        record.counter = counter;
    }

    // ECDSA P-256 over authData || sha256(clientDataJSON). Panics (aborting the
    // whole transaction) if the signature is invalid or high-S.
    let mut signed = auth_data.clone();
    signed.append(&Bytes::from(env.crypto().sha256(client_data_json)));
    let digest = env.crypto().sha256(&signed);
    env.crypto().secp256r1_verify(&record.pubkey, &digest, sig);
    Ok(advanced)
}

fn client_data_matches(env: &Env, client_data_json: &Bytes, challenge: &BytesN<32>) -> bool {
    if (client_data_json.len() as usize) < CLIENT_DATA_HEAD_LEN {
        return false;
    }
    let mut expected = [0u8; CLIENT_DATA_HEAD_LEN];
    let prefix_len = CLIENT_DATA_PREFIX.len();
    expected[..prefix_len].copy_from_slice(CLIENT_DATA_PREFIX);
    expected[prefix_len..prefix_len + b64::ENCODED_LEN]
        .copy_from_slice(&b64::encode_32(&challenge.to_array()));
    expected[CLIENT_DATA_HEAD_LEN - 1] = b'"';
    client_data_json.slice(0..CLIENT_DATA_HEAD_LEN as u32) == Bytes::from_array(env, &expected)
}
