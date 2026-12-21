//! care_program: pays a community health worker (kader) only when the patient's
//! own FIDO2 card signs the visit.
//!
//! The card's WebAuthn assertion is the only authority `record_visit` accepts.
//! There is no `require_auth` on that path: anyone may relay a signed visit, and
//! the payee is fixed by the signed `Visit`, so relaying cannot redirect funds.
#![no_std]

mod b64;
#[cfg(test)]
mod test;

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, panic_with_error,
    token::TokenClient, xdr::ToXdr, Address, Bytes, BytesN, Env,
};

const DAY_IN_LEDGERS: u32 = 17_280;
const INSTANCE_BUMP_THRESHOLD: u32 = 7 * DAY_IN_LEDGERS;
const INSTANCE_BUMP_TO: u32 = 30 * DAY_IN_LEDGERS;
const PERSISTENT_BUMP_THRESHOLD: u32 = 30 * DAY_IN_LEDGERS;
const PERSISTENT_BUMP_TO: u32 = 120 * DAY_IN_LEDGERS;

/// `clientDataJSON` must start with exactly these bytes, then the base64url
/// challenge, then a closing quote. Anything after that is ignored.
const CLIENT_DATA_PREFIX: &[u8; 36] = br#"{"type":"webauthn.get","challenge":""#;
const CLIENT_DATA_HEAD_LEN: usize = CLIENT_DATA_PREFIX.len() + b64::ENCODED_LEN + 1;

/// authenticatorData layout: rpIdHash (32) || flags (1) || signCount (4, big-endian).
const AUTH_DATA_MIN_LEN: u32 = 37;
const FLAG_USER_PRESENT: u8 = 0x01;

/// One visit, as signed by the patient's card.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Visit {
    /// Random pseudonymous handle. Never a name or an ID number.
    pub patient: BytesN<32>,
    /// The kader who gets paid. Part of the signed challenge.
    pub kader: Address,
    /// Service code, e.g. 1 = TB treatment-support visit.
    pub service: u32,
    /// Single-use nonce chosen by the client.
    pub nonce: BytesN<16>,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PatientRecord {
    /// SEC1 uncompressed P-256 public key: 0x04 || x || y.
    pub pubkey: BytesN<65>,
    /// WebAuthn credential ID, so clients can build `allowCredentials`.
    pub cred_id: Bytes,
    /// Highest non-zero signature counter seen so far.
    pub counter: u32,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Config {
    pub admin: Address,
    pub token: Address,
    pub rp_id_hash: BytesN<32>,
    pub tariff: i128,
}

/// One key enum for the whole contract, so no two entries can share a key.
#[contracttype]
#[derive(Clone)]
enum DataKey {
    Config,
    Kader(Address),
    Patient(BytesN<32>),
    Used(BytesN<16>),
}

/// Error codes are public ABI: never renumber.
#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    KaderNotRegistered = 1,
    PatientNotEnrolled = 2,
    NonceUsed = 3,
    BadRpId = 4,
    UserNotPresent = 5,
    BadClientData = 6,
    CounterNotIncreasing = 7,
    InvalidTariff = 8,
    InvalidPublicKey = 9,
    AlreadyEnrolled = 10,
    /// The token transfer to the kader failed: usually the program balance is
    /// below the tariff, or the kader has no trustline. Nothing is consumed.
    TransferFailed = 11,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct VisitPaid {
    #[topic]
    pub kader: Address,
    #[topic]
    pub patient: BytesN<32>,
    pub service: u32,
    pub amount: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct KaderRegistered {
    #[topic]
    pub kader: Address,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PatientEnrolled {
    #[topic]
    pub patient: BytesN<32>,
}

#[contract]
pub struct CareProgram;

#[contractimpl]
impl CareProgram {
    pub fn __constructor(
        env: Env,
        admin: Address,
        token: Address,
        rp_id_hash: BytesN<32>,
        tariff: i128,
    ) {
        if tariff <= 0 {
            panic_with_error!(&env, Error::InvalidTariff);
        }
        let config = Config {
            admin,
            token,
            rp_id_hash,
            tariff,
        };
        env.storage().instance().set(&DataKey::Config, &config);
        bump_instance(&env);
    }

    /// Admin only. Registering an already registered kader is a no-op.
    pub fn register_kader(env: Env, kader: Address) {
        load_config(&env).admin.require_auth();
        let key = DataKey::Kader(kader.clone());
        env.storage().persistent().set(&key, &true);
        bump_persistent(&env, &key);
        bump_instance(&env);
        KaderRegistered { kader }.publish(&env);
    }

    /// Admin only. Binds a patient handle to one card's P-256 public key.
    pub fn enroll(
        env: Env,
        patient: BytesN<32>,
        pubkey: BytesN<65>,
        cred_id: Bytes,
    ) -> Result<(), Error> {
        load_config(&env).admin.require_auth();
        if pubkey.get_unchecked(0) != 0x04 {
            return Err(Error::InvalidPublicKey);
        }
        let key = DataKey::Patient(patient.clone());
        if env.storage().persistent().has(&key) {
            return Err(Error::AlreadyEnrolled);
        }
        let record = PatientRecord {
            pubkey,
            cred_id,
            counter: 0,
        };
        env.storage().persistent().set(&key, &record);
        bump_persistent(&env, &key);
        bump_instance(&env);
        PatientEnrolled { patient }.publish(&env);
        Ok(())
    }

    /// The 32 bytes the card must sign: sha256(contract address XDR || visit XDR).
    /// Clients obtain it by simulating this function, so they never re-encode `Visit`.
    pub fn challenge(env: Env, visit: Visit) -> BytesN<32> {
        compute_challenge(&env, &visit)
    }

    /// Pays `visit.kader` the tariff if the enrolled card signed this exact visit.
    /// Checks run in a fixed order so each failure maps to one error code.
    pub fn record_visit(
        env: Env,
        visit: Visit,
        auth_data: Bytes,
        client_data_json: Bytes,
        sig: BytesN<64>,
    ) -> Result<i128, Error> {
        let config = load_config(&env);
        bump_instance(&env);
        let storage = env.storage().persistent();

        // 1. Kader registered.
        let kader_key = DataKey::Kader(visit.kader.clone());
        if !storage.get::<_, bool>(&kader_key).unwrap_or(false) {
            return Err(Error::KaderNotRegistered);
        }
        bump_persistent(&env, &kader_key);

        // 2. Patient enrolled.
        let patient_key = DataKey::Patient(visit.patient.clone());
        let mut record: PatientRecord =
            storage.get(&patient_key).ok_or(Error::PatientNotEnrolled)?;
        bump_persistent(&env, &patient_key);

        // 3. Nonce unused.
        let used_key = DataKey::Used(visit.nonce.clone());
        if storage.has(&used_key) {
            return Err(Error::NonceUsed);
        }

        // 4. authenticatorData is bound to our relying party.
        if auth_data.len() < AUTH_DATA_MIN_LEN
            || auth_data.slice(0..32) != Bytes::from(&config.rp_id_hash)
        {
            return Err(Error::BadRpId);
        }

        // 5. User present (the card was tapped). UV is deliberately not required:
        //    Android cannot do user verification over NFC.
        if auth_data.get_unchecked(32) & FLAG_USER_PRESENT == 0 {
            return Err(Error::UserNotPresent);
        }

        // 6. clientDataJSON is a webauthn.get over this visit's challenge.
        let challenge = compute_challenge(&env, &visit);
        if !client_data_matches(&env, &client_data_json, &challenge) {
            return Err(Error::BadClientData);
        }

        // 7. Signature counter must increase when the authenticator uses one.
        let counter = u32::from_be_bytes([
            auth_data.get_unchecked(33),
            auth_data.get_unchecked(34),
            auth_data.get_unchecked(35),
            auth_data.get_unchecked(36),
        ]);
        let counter_advanced = counter > 0;
        if counter_advanced {
            if counter <= record.counter {
                return Err(Error::CounterNotIncreasing);
            }
            record.counter = counter;
        }

        // 8. WebAuthn signature: ECDSA P-256 over authData || sha256(clientDataJSON).
        //    Panics (aborting the whole transaction) if the signature is invalid.
        let mut signed = auth_data.clone();
        signed.append(&Bytes::from(env.crypto().sha256(&client_data_json)));
        let digest = env.crypto().sha256(&signed);
        env.crypto().secp256r1_verify(&record.pubkey, &digest, &sig);

        // 9. Effects, then the transfer. Returning an error rolls all of this back,
        //    so a failed transfer leaves the nonce unused. The token's own error
        //    codes would otherwise surface under our numbering, hence try_transfer.
        storage.set(&used_key, &true);
        bump_persistent(&env, &used_key);
        if counter_advanced {
            storage.set(&patient_key, &record);
        }
        let transfer = TokenClient::new(&env, &config.token).try_transfer(
            &env.current_contract_address(),
            &visit.kader,
            &config.tariff,
        );
        if !matches!(transfer, Ok(Ok(()))) {
            return Err(Error::TransferFailed);
        }
        VisitPaid {
            kader: visit.kader,
            patient: visit.patient,
            service: visit.service,
            amount: config.tariff,
        }
        .publish(&env);
        Ok(config.tariff)
    }

    pub fn get_patient(env: Env, patient: BytesN<32>) -> Option<PatientRecord> {
        env.storage().persistent().get(&DataKey::Patient(patient))
    }

    pub fn is_kader(env: Env, kader: Address) -> bool {
        env.storage()
            .persistent()
            .get(&DataKey::Kader(kader))
            .unwrap_or(false)
    }

    pub fn is_used(env: Env, nonce: BytesN<16>) -> bool {
        env.storage().persistent().has(&DataKey::Used(nonce))
    }

    pub fn config(env: Env) -> Config {
        load_config(&env)
    }
}

fn load_config(env: &Env) -> Config {
    // Always present: the constructor writes it atomically at deploy time.
    env.storage().instance().get(&DataKey::Config).unwrap()
}

fn compute_challenge(env: &Env, visit: &Visit) -> BytesN<32> {
    let mut data = env.current_contract_address().to_xdr(env);
    data.append(&visit.clone().to_xdr(env));
    env.crypto().sha256(&data).into()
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

fn bump_instance(env: &Env) {
    env.storage()
        .instance()
        .extend_ttl(INSTANCE_BUMP_THRESHOLD, INSTANCE_BUMP_TO);
}

fn bump_persistent(env: &Env, key: &DataKey) {
    env.storage()
        .persistent()
        .extend_ttl(key, PERSISTENT_BUMP_THRESHOLD, PERSISTENT_BUMP_TO);
}
