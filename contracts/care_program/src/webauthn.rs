//! The card checks for visits and audits, with this contract's error codes.
//! The checks themselves live in the shared `proof-webauthn` crate.

use crate::{Error, PatientRecord};
use proof_webauthn::Failure;
use soroban_sdk::{Bytes, BytesN, Env};

/// Verifies one assertion from the enrolled card over `challenge`. On success
/// `record.counter` holds the new counter in memory; the return value says
/// whether it advanced, so the caller knows to store the record.
pub(crate) fn verify(
    env: &Env,
    rp_id_hash: &BytesN<32>,
    record: &mut PatientRecord,
    challenge: &BytesN<32>,
    auth_data: &Bytes,
    client_data_json: &Bytes,
    sig: &BytesN<64>,
) -> Result<bool, Error> {
    proof_webauthn::verify(
        env,
        rp_id_hash,
        &record.pubkey,
        &mut record.counter,
        challenge,
        auth_data,
        client_data_json,
        sig,
    )
    .map_err(|failure| match failure {
        Failure::BadRpId => Error::BadRpId,
        Failure::UserNotPresent => Error::UserNotPresent,
        Failure::BadClientData => Error::BadClientData,
        Failure::CounterNotIncreasing => Error::CounterNotIncreasing,
    })
}
