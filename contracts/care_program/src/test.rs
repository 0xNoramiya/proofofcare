//! Contract tests. The `p256` crate plays the patient's FIDO2 card: it signs
//! `authData || sha256(clientDataJSON)` exactly like a security key. A mock
//! SEP-40 oracle stands in for the rupiah price feed.
extern crate std;

use super::*;
use p256::{
    ecdsa::{signature::Signer, Signature, SigningKey},
    elliptic_curve::scalar::IsHigh,
};
use sha2::{Digest, Sha256};
use soroban_sdk::{
    testutils::{
        storage::{Instance as _, Persistent as _, Temporary as _},
        Address as _, Events as _, Ledger as _, MockAuth, MockAuthInvoke,
    },
    token::{StellarAssetClient, TokenClient},
    Event as _, IntoVal,
};
use std::{format, string::String, vec::Vec as StdVec};

const RP_ID: &str = "localhost";
const NOW: u64 = 1_797_800_000;
const TARIFF_IDR: i128 = 50_000;
const BONUS_IDR: i128 = 100_000;
/// USD per IDR, 14 decimals: 1 USD = 16,666.67 IDR, so Rp 50,000 = 3 USD.
const IDR_PRICE: i128 = 6_000_000_000;
const TARIFF: i128 = 30_000_000; // 3 TUSD, 7 decimals
const BONUS: i128 = 60_000_000; // 6 TUSD
const FUNDING: i128 = 10_000_000_000; // 1000 TUSD
const WINDOW: u64 = 3_600;
const MAX_PRICE_AGE: u64 = 30 * DAY_IN_SECONDS;
const MAX_VISIT_PAYOUT: i128 = 2 * TARIFF;
const MAX_BONUS_PAYOUT: i128 = 2 * BONUS;
const ENDS_AT: u64 = NOW + 365 * DAY_IN_SECONDS;
const SERVICE_TB: u32 = 1;
const ORIGIN_KEYS: &str = r#","origin":"http://localhost:8787","crossOrigin":false"#;

mod mock_oracle {
    use crate::{Asset, PriceData};
    use soroban_sdk::{contract, contractimpl, contracttype, Env, Symbol};

    #[contracttype]
    enum Key {
        Price,
    }

    /// SEP-40 subset with a single IDR price, 14 decimals, base USD.
    #[contract]
    pub struct MockOracle;

    #[contractimpl]
    impl MockOracle {
        pub fn set_price(env: Env, price: i128, timestamp: u64) {
            env.storage()
                .instance()
                .set(&Key::Price, &PriceData { price, timestamp });
        }

        pub fn decimals(_env: Env) -> u32 {
            14
        }

        pub fn lastprice(env: Env, asset: Asset) -> Option<PriceData> {
            match asset {
                Asset::Other(s) if s == Symbol::new(&env, "IDR") => {
                    env.storage().instance().get(&Key::Price)
                }
                _ => None,
            }
        }
    }
}
use mock_oracle::{MockOracle, MockOracleClient};

fn sha256(data: &[u8]) -> [u8; 32] {
    Sha256::digest(data).into()
}

fn card(seed: u8) -> SigningKey {
    let mut bytes = [seed; 32];
    bytes[0] = 0x01; // keep the scalar well below the curve order
    SigningKey::from_slice(&bytes).unwrap()
}

fn pubkey_of(env: &Env, card: &SigningKey) -> BytesN<65> {
    let point = card.verifying_key().to_encoded_point(false);
    BytesN::from_array(env, point.as_bytes().try_into().unwrap())
}

fn policy(env: &Env, upfront_bps: u32, audit_rate_bps: u32) -> Policy {
    Policy {
        tariff_fiat: TARIFF_IDR,
        bonus_fiat: BONUS_IDR,
        fiat: Symbol::new(env, "IDR"),
        max_price_age: MAX_PRICE_AGE,
        upfront_bps,
        audit_rate_bps,
        audit_window: WINDOW,
        min_visits_for_bonus: 2,
        max_visit_payout: MAX_VISIT_PAYOUT,
        max_bonus_payout: MAX_BONUS_PAYOUT,
        donor: Address::generate(env),
        ends_at: ENDS_AT,
    }
}

struct Setup<'a> {
    env: &'a Env,
    contract: Address,
    client: CareProgramClient<'a>,
    token: TokenClient<'a>,
    sac: StellarAssetClient<'a>,
    oracle: MockOracleClient<'a>,
    admin: Address,
    operator: Address,
    donor: Address,
    auditor: Address,
    clinician: Address,
    kader: Address,
    kader2: Address,
    patient: BytesN<32>,
    card: SigningKey,
}

/// Deploys a SAC, a mock oracle and the program, funds it, registers two
/// kaders, an auditor and a clinician, enrolls one card and posts today's
/// beacon. Ends with auth mocking switched off: `record_visit` must need none.
fn setup_with(env: &Env, funding: i128, policy: Policy) -> Setup<'_> {
    setup_inner(env, funding, policy, None)
}

/// As `setup_with`, optionally running the program from its built Wasm.
fn setup_inner<'a>(env: &'a Env, funding: i128, policy: Policy, wasm: Option<&[u8]>) -> Setup<'a> {
    env.ledger().set_timestamp(NOW);
    env.mock_all_auths();
    let admin = Address::generate(env);
    let operator = Address::generate(env);
    let issuer = Address::generate(env);
    let token_id = env.register_stellar_asset_contract_v2(issuer).address();
    let oracle_id = env.register(MockOracle, ());
    let oracle = MockOracleClient::new(env, &oracle_id);
    oracle.set_price(&IDR_PRICE, &NOW);
    let rp_id_hash = BytesN::from_array(env, &sha256(RP_ID.as_bytes()));
    let donor = policy.donor.clone();
    let args = (
        admin.clone(),
        operator.clone(),
        token_id.clone(),
        oracle_id,
        rp_id_hash,
        policy,
    );
    let contract = match wasm {
        Some(bytes) => env.register(bytes, args),
        None => env.register(CareProgram, args),
    };
    let client = CareProgramClient::new(env, &contract);
    let token = TokenClient::new(env, &token_id);
    let sac = StellarAssetClient::new(env, &token_id);
    if funding > 0 {
        sac.mint(&contract, &funding);
    }

    let kader = Address::generate(env);
    let kader2 = Address::generate(env);
    let auditor = Address::generate(env);
    let clinician = Address::generate(env);
    client.register_kader(&kader);
    client.register_kader(&kader2);
    client.register_auditor(&auditor);
    client.register_clinician(&clinician);

    let card = card(7);
    let patient = BytesN::from_array(env, &[0xab; 32]);
    client.enroll(
        &patient,
        &pubkey_of(env, &card),
        &Bytes::from_slice(env, b"credential-1"),
    );
    client.post_beacon(&BytesN::from_array(env, &[0x5e; 32]));

    env.set_auths(&[]);
    Setup {
        env,
        contract,
        client,
        token,
        sac,
        oracle,
        admin,
        operator,
        donor,
        auditor,
        clinician,
        kader,
        kader2,
        patient,
        card,
    }
}

/// Pays everything upfront and never audits, like the first version.
fn setup(env: &Env, funding: i128) -> Setup<'_> {
    setup_with(env, funding, policy(env, BPS, 0))
}

/// Moves the ledger forward one day and posts that day's beacon.
fn next_day(s: &Setup) {
    let now = s.env.ledger().timestamp() + DAY_IN_SECONDS;
    s.env.ledger().set_timestamp(now);
    s.env.mock_all_auths();
    let day = (now / DAY_IN_SECONDS) as u8;
    s.client.post_beacon(&BytesN::from_array(s.env, &[day; 32]));
    s.env.set_auths(&[]);
}

fn enroll_card(s: &Setup, seed: u8) -> (BytesN<32>, SigningKey) {
    let card = card(seed);
    let handle = BytesN::from_array(s.env, &[seed; 32]);
    s.env.mock_all_auths();
    s.client.enroll(
        &handle,
        &pubkey_of(s.env, &card),
        &Bytes::from_slice(s.env, &[seed]),
    );
    s.env.set_auths(&[]);
    (handle, card)
}

/// What the authenticator puts into its assertion.
struct Params<'p> {
    rp_id: &'p str,
    flags: u8,
    counter: u32,
    typ: &'p str,
    trailing: String,
}

impl Default for Params<'_> {
    fn default() -> Self {
        Params {
            rp_id: RP_ID,
            flags: 0x01,
            counter: 0,
            typ: "webauthn.get",
            trailing: String::from(ORIGIN_KEYS),
        }
    }
}

struct Assertion {
    auth_data: Bytes,
    client_data_json: Bytes,
    sig: BytesN<64>,
}

fn sig_bytes(env: &Env, sig: &Signature) -> BytesN<64> {
    let mut out = [0u8; 64];
    out.copy_from_slice(&sig.to_bytes());
    BytesN::from_array(env, &out)
}

fn auth_data_for(p: &Params) -> StdVec<u8> {
    let mut auth_data = StdVec::from(sha256(p.rp_id.as_bytes()));
    auth_data.push(p.flags);
    auth_data.extend_from_slice(&p.counter.to_be_bytes());
    auth_data
}

fn b64url(challenge: &BytesN<32>) -> String {
    String::from_utf8(b64::encode_32(&challenge.to_array()).to_vec()).unwrap()
}

/// Signs like a WebAuthn authenticator and returns a low-S signature.
fn card_sign(card: &SigningKey, auth_data: &[u8], client_data: &str) -> Signature {
    let mut message = auth_data.to_vec();
    message.extend_from_slice(&sha256(client_data.as_bytes()));
    let sig: Signature = card.sign(&message);
    sig.normalize_s().unwrap_or(sig)
}

fn assertion_raw(
    card: &SigningKey,
    challenge: &BytesN<32>,
    p: &Params,
) -> (StdVec<u8>, String, Signature) {
    let auth_data = auth_data_for(p);
    let client_data = format!(
        r#"{{"type":"{}","challenge":"{}"{}}}"#,
        p.typ,
        b64url(challenge),
        p.trailing
    );
    let sig = card_sign(card, &auth_data, &client_data);
    (auth_data, client_data, sig)
}

fn assertion_from(env: &Env, auth_data: &[u8], client_data: &str, sig: &Signature) -> Assertion {
    Assertion {
        auth_data: Bytes::from_slice(env, auth_data),
        client_data_json: Bytes::from_slice(env, client_data.as_bytes()),
        sig: sig_bytes(env, sig),
    }
}

fn sign_challenge(s: &Setup, card: &SigningKey, challenge: &BytesN<32>, p: &Params) -> Assertion {
    let (auth_data, client_data, sig) = assertion_raw(card, challenge, p);
    assertion_from(s.env, &auth_data, &client_data, &sig)
}

fn sign_with(s: &Setup, card: &SigningKey, visit: &Visit, p: &Params) -> Assertion {
    sign_challenge(s, card, &s.client.challenge(visit), p)
}

fn sign(s: &Setup, visit: &Visit, p: &Params) -> Assertion {
    sign_with(s, &s.card, visit, p)
}

fn visit_of(s: &Setup, patient: &BytesN<32>, kader: &Address, nonce: u8) -> Visit {
    Visit {
        patient: patient.clone(),
        kader: kader.clone(),
        service: SERVICE_TB,
        nonce: BytesN::from_array(s.env, &[nonce; 16]),
        beacon: s
            .client
            .beacon()
            .unwrap_or(BytesN::from_array(s.env, &[0; 32])),
    }
}

fn visit_for(s: &Setup, kader: &Address, nonce: u8) -> Visit {
    visit_of(s, &s.patient, kader, nonce)
}

type TryResult = Result<
    Result<PaidVisit, soroban_sdk::ConversionError>,
    Result<Error, soroban_sdk::InvokeError>,
>;

fn submit(s: &Setup, visit: &Visit, a: &Assertion) -> TryResult {
    s.client
        .try_record_visit(visit, &a.auth_data, &a.client_data_json, &a.sig)
}

fn contract_err(e: Error) -> TryResult {
    Err(Ok(e))
}

/// The result of a visit paid in full upfront, as `setup` configures.
fn paid_in_full(s: &Setup) -> TryResult {
    Ok(Ok(PaidVisit {
        total: TARIFF,
        upfront: TARIFF,
        held: 0,
        due: s.env.ledger().timestamp() + WINDOW,
    }))
}

/// The stored draw. Tests read storage directly: no public function returns it.
fn drawn(s: &Setup, nonce: &BytesN<16>) -> bool {
    s.env.as_contract(&s.contract, || {
        let payout: Payout = s
            .env
            .storage()
            .persistent()
            .get(&DataKey::Payout(nonce.clone()))
            .unwrap();
        payout.audit
    })
}

/// The challenge a card would have signed for `visit` on another `day`.
fn challenge_on(s: &Setup, day: u64, visit: &Visit) -> BytesN<32> {
    s.env.as_contract(&s.contract, || {
        compute_challenge(s.env, &Statement::Visit(day, visit.clone()))
    })
}

fn pay_one(s: &Setup, patient: &BytesN<32>, card: &SigningKey, nonce: u8) -> (Visit, PaidVisit) {
    let visit = visit_of(s, patient, &s.kader, nonce);
    let a = sign_with(s, card, &visit, &Params::default());
    let paid = s
        .client
        .record_visit(&visit, &a.auth_data, &a.client_data_json, &a.sig);
    (visit, paid)
}

// ---------------------------------------------------------------- happy path

#[test]
fn happy_path_pays_the_kader_exactly_the_tariff() {
    let env = Env::default();
    let s = setup(&env, FUNDING);
    let visit = visit_for(&s, &s.kader, 1);
    let a = sign(&s, &visit, &Params::default());
    let kader_before = s.token.balance(&s.kader);

    let paid = s
        .client
        .record_visit(&visit, &a.auth_data, &a.client_data_json, &a.sig);

    // No account authorized anything: the card signature was the only authority.
    assert!(env.auths().is_empty());
    let expected = VisitPaid {
        kader: s.kader.clone(),
        patient: s.patient.clone(),
        service: SERVICE_TB,
        nonce: visit.nonce.clone(),
        total: TARIFF,
        upfront: TARIFF,
        held: 0,
        audit: false,
    };
    assert_eq!(
        env.events().all().filter_by_contract(&s.contract),
        std::vec![expected.to_xdr(&env, &s.contract)]
    );
    assert_eq!(Ok(Ok(paid)), paid_in_full(&s));
    assert_eq!(s.token.balance(&s.kader), kader_before + TARIFF);
    assert_eq!(s.token.balance(&s.contract), FUNDING - TARIFF);
    assert_eq!(s.token.balance(&s.kader2), 0);
    assert!(s.client.is_used(&visit.nonce));
    assert_eq!(s.client.visits(&s.patient, &s.kader), 1);
}

#[test]
fn chrome_style_trailing_key_in_client_data_is_accepted() {
    let env = Env::default();
    let s = setup(&env, FUNDING);
    let visit = visit_for(&s, &s.kader, 1);
    let p = Params {
        trailing: format!(
            "{}{}",
            ORIGIN_KEYS,
            r#","other_keys_can_be_added_here":"do not compare clientDataJSON against a template. See https://goo.gl/yabPex""#
        ),
        ..Params::default()
    };
    let a = sign(&s, &visit, &p);
    assert_eq!(submit(&s, &visit, &a), paid_in_full(&s));
}

#[test]
fn user_verification_flag_is_not_required_but_allowed() {
    let env = Env::default();
    let s = setup(&env, FUNDING);
    // UP only (what Android NFC produces).
    let v1 = visit_for(&s, &s.kader, 1);
    let a1 = sign(&s, &v1, &Params::default());
    assert_eq!(submit(&s, &v1, &a1), paid_in_full(&s));
    // UP + UV.
    next_day(&s);
    let v2 = visit_for(&s, &s.kader, 2);
    let a2 = sign(
        &s,
        &v2,
        &Params {
            flags: 0x05,
            ..Params::default()
        },
    );
    assert_eq!(submit(&s, &v2, &a2), paid_in_full(&s));
}

// ------------------------------------------------------------ replay, binding

#[test]
fn replaying_the_same_signature_fails_with_nonce_used() {
    let env = Env::default();
    let s = setup(&env, FUNDING);
    let visit = visit_for(&s, &s.kader, 1);
    let a = sign(&s, &visit, &Params::default());
    assert_eq!(submit(&s, &visit, &a), paid_in_full(&s));

    assert_eq!(submit(&s, &visit, &a), contract_err(Error::NonceUsed));
    assert_eq!(s.token.balance(&s.kader), TARIFF);
}

#[test]
fn swapping_in_another_registered_kader_fails_with_bad_client_data() {
    let env = Env::default();
    let s = setup(&env, FUNDING);
    let signed = visit_for(&s, &s.kader, 1);
    let a = sign(&s, &signed, &Params::default());
    assert!(s.client.is_kader(&s.kader2));

    let swapped = Visit {
        kader: s.kader2.clone(),
        ..signed.clone()
    };
    assert_eq!(submit(&s, &swapped, &a), contract_err(Error::BadClientData));
    assert_eq!(s.token.balance(&s.kader), 0);
    assert_eq!(s.token.balance(&s.kader2), 0);
    assert!(!s.client.is_used(&signed.nonce));
}

#[test]
fn changing_the_service_after_signing_fails_with_bad_client_data() {
    let env = Env::default();
    let s = setup(&env, FUNDING);
    let signed = visit_for(&s, &s.kader, 1);
    let a = sign(&s, &signed, &Params::default());
    let changed = Visit {
        service: 2,
        ..signed
    };
    assert_eq!(submit(&s, &changed, &a), contract_err(Error::BadClientData));
}

#[test]
fn changing_the_nonce_after_signing_fails_with_bad_client_data() {
    let env = Env::default();
    let s = setup(&env, FUNDING);
    let signed = visit_for(&s, &s.kader, 1);
    let a = sign(&s, &signed, &Params::default());
    let changed = Visit {
        nonce: BytesN::from_array(&env, &[9; 16]),
        ..signed
    };
    assert_eq!(submit(&s, &changed, &a), contract_err(Error::BadClientData));
}

fn second_program<'a>(s: &Setup<'a>) -> CareProgramClient<'a> {
    let env = s.env;
    env.mock_all_auths();
    let other = env.register(
        CareProgram,
        (
            s.admin.clone(),
            s.operator.clone(),
            s.token.address.clone(),
            s.client.config().oracle,
            BytesN::from_array(env, &sha256(RP_ID.as_bytes())),
            policy(env, BPS, 0),
        ),
    );
    let client = CareProgramClient::new(env, &other);
    env.set_auths(&[]);
    client
}

#[test]
fn challenge_is_deterministic_and_bound_to_the_contract_address() {
    let env = Env::default();
    let s = setup(&env, FUNDING);
    let visit = visit_for(&s, &s.kader, 1);
    assert_eq!(s.client.challenge(&visit), s.client.challenge(&visit));
    let other = second_program(&s);
    assert_ne!(other.challenge(&visit), s.client.challenge(&visit));
}

#[test]
fn a_signature_for_one_program_cannot_be_spent_at_another() {
    let env = Env::default();
    let s = setup(&env, FUNDING);
    let visit = visit_for(&s, &s.kader, 1);
    let a = sign(&s, &visit, &Params::default());

    // A second program with the same admin, operator, kader, patient, card and
    // even the same beacon value.
    let other = second_program(&s);
    env.mock_all_auths();
    s.sac.mint(&other.address, &FUNDING);
    other.register_kader(&s.kader);
    other.enroll(
        &s.patient,
        &pubkey_of(&env, &s.card),
        &Bytes::from_slice(&env, b"credential-1"),
    );
    other.post_beacon(&visit.beacon);
    env.set_auths(&[]);

    assert_eq!(
        other.try_record_visit(&visit, &a.auth_data, &a.client_data_json, &a.sig),
        Err(Ok(Error::BadClientData))
    );
}

// ------------------------------------------------------- authenticator data

#[test]
fn wrong_rp_id_hash_fails_with_bad_rp_id() {
    let env = Env::default();
    let s = setup(&env, FUNDING);
    let visit = visit_for(&s, &s.kader, 1);
    let a = sign(
        &s,
        &visit,
        &Params {
            rp_id: "evil.example",
            ..Params::default()
        },
    );
    assert_eq!(submit(&s, &visit, &a), contract_err(Error::BadRpId));
}

#[test]
fn truncated_auth_data_fails_with_bad_rp_id() {
    let env = Env::default();
    let s = setup(&env, FUNDING);
    let visit = visit_for(&s, &s.kader, 1);
    let mut a = sign(&s, &visit, &Params::default());
    a.auth_data = a.auth_data.slice(0..36);
    assert_eq!(submit(&s, &visit, &a), contract_err(Error::BadRpId));
}

#[test]
fn cleared_user_present_flag_fails_with_user_not_present() {
    let env = Env::default();
    let s = setup(&env, FUNDING);
    let v1 = visit_for(&s, &s.kader, 1);
    let a1 = sign(
        &s,
        &v1,
        &Params {
            flags: 0x00,
            ..Params::default()
        },
    );
    assert_eq!(submit(&s, &v1, &a1), contract_err(Error::UserNotPresent));
    // UV without UP is still not a tap.
    let v2 = visit_for(&s, &s.kader, 2);
    let a2 = sign(
        &s,
        &v2,
        &Params {
            flags: 0x04,
            ..Params::default()
        },
    );
    assert_eq!(submit(&s, &v2, &a2), contract_err(Error::UserNotPresent));
}

#[test]
fn webauthn_create_type_fails_with_bad_client_data() {
    let env = Env::default();
    let s = setup(&env, FUNDING);
    let visit = visit_for(&s, &s.kader, 1);
    let a = sign(
        &s,
        &visit,
        &Params {
            typ: "webauthn.create",
            ..Params::default()
        },
    );
    assert_eq!(submit(&s, &visit, &a), contract_err(Error::BadClientData));
}

#[test]
fn client_data_must_carry_exactly_this_challenge() {
    let env = Env::default();
    let s = setup(&env, FUNDING);
    let visit = visit_for(&s, &s.kader, 1);
    let challenge = b64url(&s.client.challenge(&visit));
    let auth_data = auth_data_for(&Params::default());
    let bad = [
        // The challenge string continues past the 43 expected characters.
        format!(r#"{{"type":"webauthn.get","challenge":"{challenge}X"{ORIGIN_KEYS}}}"#),
        // Keys in a different order.
        format!(r#"{{"challenge":"{challenge}","type":"webauthn.get"{ORIGIN_KEYS}}}"#),
        // Whitespace is not tolerated.
        format!(r#"{{"type": "webauthn.get","challenge":"{challenge}"{ORIGIN_KEYS}}}"#),
        // Standard base64 with padding instead of base64url.
        format!(r#"{{"type":"webauthn.get","challenge":"{challenge}="{ORIGIN_KEYS}}}"#),
        // Truncated.
        format!(
            r#"{{"type":"webauthn.get","challenge":"{}"#,
            &challenge[..42]
        ),
    ];
    for client_data in bad {
        let sig = card_sign(&s.card, &auth_data, &client_data);
        let a = assertion_from(&env, &auth_data, &client_data, &sig);
        assert_eq!(
            submit(&s, &visit, &a),
            contract_err(Error::BadClientData),
            "{client_data}"
        );
    }
}

#[test]
fn counter_must_increase_when_non_zero_and_zero_is_always_accepted() {
    let env = Env::default();
    let s = setup(&env, FUNDING);
    // Each attempt on a new day, so only the counter decides.
    let with_counter = |nonce: u8, counter: u32| {
        next_day(&s);
        let v = visit_for(&s, &s.kader, nonce);
        let a = sign(
            &s,
            &v,
            &Params {
                counter,
                ..Params::default()
            },
        );
        submit(&s, &v, &a)
    };
    let ok = |result: TryResult| matches!(result, Ok(Ok(PaidVisit { total: TARIFF, .. })));

    assert!(ok(with_counter(1, 0)));
    assert!(ok(with_counter(2, 0)));
    assert!(ok(with_counter(3, 5)));
    assert_eq!(s.client.get_patient(&s.patient).unwrap().counter, 5);
    assert_eq!(
        with_counter(4, 5),
        contract_err(Error::CounterNotIncreasing)
    );
    assert_eq!(
        with_counter(5, 4),
        contract_err(Error::CounterNotIncreasing)
    );
    assert!(ok(with_counter(6, 0)));
    // A zero counter does not reset the stored high-water mark.
    assert_eq!(s.client.get_patient(&s.patient).unwrap().counter, 5);
    assert_eq!(
        with_counter(7, 5),
        contract_err(Error::CounterNotIncreasing)
    );
    assert!(ok(with_counter(8, 6)));
    assert_eq!(s.client.get_patient(&s.patient).unwrap().counter, 6);
}

// --------------------------------------------------------------- signatures

#[test]
fn a_signature_from_a_different_key_fails() {
    let env = Env::default();
    let s = setup(&env, FUNDING);
    let visit = visit_for(&s, &s.kader, 1);
    let a = sign_with(&s, &card(42), &visit, &Params::default());

    let result = submit(&s, &visit, &a);
    assert!(matches!(result, Err(Err(_))), "got {result:?}");
    assert!(!s.client.is_used(&visit.nonce));
    assert_eq!(s.token.balance(&s.kader), 0);
}

#[test]
fn a_tampered_signature_fails() {
    let env = Env::default();
    let s = setup(&env, FUNDING);
    let visit = visit_for(&s, &s.kader, 1);
    let mut a = sign(&s, &visit, &Params::default());
    let mut raw = a.sig.to_array();
    raw[63] ^= 0x01;
    a.sig = BytesN::from_array(&env, &raw);
    assert!(matches!(submit(&s, &visit, &a), Err(Err(_))));
    assert!(!s.client.is_used(&visit.nonce));
}

#[test]
fn a_high_s_signature_is_rejected_so_clients_must_normalize() {
    let env = Env::default();
    let s = setup(&env, FUNDING);
    let visit = visit_for(&s, &s.kader, 1);
    let challenge = s.client.challenge(&visit);
    let (auth_data, client_data, low) = assertion_raw(&s.card, &challenge, &Params::default());
    let (r, s_scalar) = low.split_scalars();
    let high = Signature::from_scalars(r, -s_scalar).unwrap();
    assert!(bool::from(high.s().is_high()));

    let a = assertion_from(&env, &auth_data, &client_data, &high);
    assert!(matches!(submit(&s, &visit, &a), Err(Err(_))));

    // The same signature in low-S form pays.
    let a = Assertion {
        sig: sig_bytes(&env, &low),
        ..a
    };
    assert_eq!(submit(&s, &visit, &a), paid_in_full(&s));
}

// ------------------------------------------------------ registry and ordering

#[test]
fn unregistered_kader_fails_with_kader_not_registered() {
    let env = Env::default();
    let s = setup(&env, FUNDING);
    let stranger = Address::generate(&env);
    let visit = visit_for(&s, &stranger, 1);
    let a = sign(&s, &visit, &Params::default());
    assert_eq!(
        submit(&s, &visit, &a),
        contract_err(Error::KaderNotRegistered)
    );
}

#[test]
fn unenrolled_patient_fails_with_patient_not_enrolled() {
    let env = Env::default();
    let s = setup(&env, FUNDING);
    let visit = Visit {
        patient: BytesN::from_array(&env, &[0xcd; 32]),
        ..visit_for(&s, &s.kader, 1)
    };
    let a = sign(&s, &visit, &Params::default());
    assert_eq!(
        submit(&s, &visit, &a),
        contract_err(Error::PatientNotEnrolled)
    );
}

#[test]
fn checks_run_in_the_documented_order() {
    let env = Env::default();
    let s = setup(&env, FUNDING);
    let used = visit_for(&s, &s.kader, 1);
    let ok = sign(&s, &used, &Params::default());
    assert_eq!(submit(&s, &used, &ok), paid_in_full(&s));

    let stranger = Address::generate(&env);
    let unknown_patient = BytesN::from_array(&env, &[0xcd; 32]);
    let wrong_beacon = BytesN::from_array(&env, &[0xbb; 32]);
    let every_fault = Params {
        rp_id: "evil.example",
        flags: 0x00,
        typ: "webauthn.create",
        counter: 0,
        ..Params::default()
    };

    // 1 beats 2..: unregistered kader and unknown patient and used nonce.
    let v = Visit {
        kader: stranger,
        patient: unknown_patient.clone(),
        beacon: wrong_beacon.clone(),
        ..used.clone()
    };
    let a = sign(&s, &v, &every_fault);
    assert_eq!(submit(&s, &v, &a), contract_err(Error::KaderNotRegistered));

    // 2 beats 3..: unknown patient with a used nonce.
    let v = Visit {
        patient: unknown_patient,
        beacon: wrong_beacon.clone(),
        ..used.clone()
    };
    let a = sign(&s, &v, &every_fault);
    assert_eq!(submit(&s, &v, &a), contract_err(Error::PatientNotEnrolled));

    // 3 beats 4..: used nonce with a wrong beacon and bad authenticator data.
    let v = Visit {
        beacon: wrong_beacon.clone(),
        ..used.clone()
    };
    let a = sign(&s, &v, &every_fault);
    assert_eq!(submit(&s, &v, &a), contract_err(Error::NonceUsed));

    // 4 beats 5..: wrong beacon on a day this patient was already paid.
    let v = Visit {
        beacon: wrong_beacon,
        ..visit_for(&s, &s.kader, 2)
    };
    let a = sign(&s, &v, &every_fault);
    assert_eq!(submit(&s, &v, &a), contract_err(Error::BadBeacon));

    // 5 beats 6..: already paid today, with bad authenticator data.
    let v = visit_for(&s, &s.kader, 2);
    let a = sign(&s, &v, &every_fault);
    assert_eq!(submit(&s, &v, &a), contract_err(Error::DailyLimit));

    // 6 beats 7..: bad RP ID, no UP, wrong type.
    next_day(&s);
    let fresh = visit_for(&s, &s.kader, 2);
    let a = sign(&s, &fresh, &every_fault);
    assert_eq!(submit(&s, &fresh, &a), contract_err(Error::BadRpId));

    // 7 beats 8..: no UP and wrong type.
    let a = sign(
        &s,
        &fresh,
        &Params {
            rp_id: RP_ID,
            ..every_fault
        },
    );
    assert_eq!(submit(&s, &fresh, &a), contract_err(Error::UserNotPresent));

    // 8 beats 9..: wrong type with a stale counter.
    let bump = visit_for(&s, &s.kader, 3);
    let a = sign(
        &s,
        &bump,
        &Params {
            counter: 9,
            ..Params::default()
        },
    );
    assert_eq!(submit(&s, &bump, &a), paid_in_full(&s));
    next_day(&s);
    let fresh = visit_for(&s, &s.kader, 4);
    let a = sign(
        &s,
        &fresh,
        &Params {
            typ: "webauthn.create",
            counter: 3,
            ..Params::default()
        },
    );
    assert_eq!(submit(&s, &fresh, &a), contract_err(Error::BadClientData));

    // 9 beats 10: stale counter with a signature from the wrong key.
    let a = sign_with(
        &s,
        &card(42),
        &fresh,
        &Params {
            counter: 3,
            ..Params::default()
        },
    );
    assert_eq!(
        submit(&s, &fresh, &a),
        contract_err(Error::CounterNotIncreasing)
    );

    // 10 beats 11: a wrong-key signature fails even with no price available.
    s.oracle.set_price(&0, &env.ledger().timestamp());
    let a = sign_with(&s, &card(42), &fresh, &Params::default());
    assert!(matches!(submit(&s, &fresh, &a), Err(Err(_))));

    // 11: a valid tap with no usable price.
    let a = sign(&s, &fresh, &Params::default());
    assert_eq!(
        submit(&s, &fresh, &a),
        contract_err(Error::PriceUnavailable)
    );
}

// ---------------------------------------------------------- beacon, daily

#[test]
fn a_visit_must_carry_todays_beacon() {
    let env = Env::default();
    let s = setup(&env, FUNDING);
    let yesterday = s.client.beacon().unwrap();

    // A made-up beacon.
    let v = Visit {
        beacon: BytesN::from_array(&env, &[0x77; 32]),
        ..visit_for(&s, &s.kader, 1)
    };
    let a = sign(&s, &v, &Params::default());
    assert_eq!(submit(&s, &v, &a), contract_err(Error::BadBeacon));

    // A visit signed yesterday and submitted today.
    let signed_yesterday = visit_for(&s, &s.kader, 2);
    let a = sign(&s, &signed_yesterday, &Params::default());
    next_day(&s);
    assert_ne!(s.client.beacon().unwrap(), yesterday);
    assert_eq!(
        submit(&s, &signed_yesterday, &a),
        contract_err(Error::BadBeacon)
    );

    // A day with no beacon posted yet: nothing can be paid.
    env.ledger()
        .set_timestamp(env.ledger().timestamp() + DAY_IN_SECONDS);
    assert_eq!(s.client.beacon(), None);
    let v = visit_for(&s, &s.kader, 3);
    let a = sign(&s, &v, &Params::default());
    assert_eq!(submit(&s, &v, &a), contract_err(Error::BadBeacon));
    assert!(!s.client.is_used(&v.nonce));
}

#[test]
fn a_visit_signature_is_bound_to_its_day_even_if_a_beacon_repeats() {
    let env = Env::default();
    let s = setup(&env, FUNDING);
    let visit = visit_for(&s, &s.kader, 1);
    let a = sign(&s, &visit, &Params::default());
    assert_eq!(submit(&s, &visit, &a), paid_in_full(&s));

    // Days later a careless operator posts the same beacon value again, and
    // the same visit is re-signed under a fresh nonce. The old signature
    // fails: the day it was made on is part of what the card signed.
    env.ledger().set_timestamp(NOW + 3 * DAY_IN_SECONDS);
    env.mock_all_auths();
    s.client.post_beacon(&visit.beacon);
    env.set_auths(&[]);
    let fresh = Visit {
        nonce: BytesN::from_array(&env, &[0xee; 16]),
        ..visit.clone()
    };
    let old = sign_challenge(
        &s,
        &s.card,
        &challenge_on(&s, NOW / DAY_IN_SECONDS, &fresh),
        &Params::default(),
    );
    assert_eq!(submit(&s, &fresh, &old), contract_err(Error::BadClientData));
    assert_eq!(s.token.balance(&s.kader), TARIFF);
}

#[test]
fn a_nonce_stays_used_after_its_payout_record_expires() {
    let env = Env::default();
    let s = setup_with(&env, FUNDING, policy(&env, 7_000, 0));
    let visit = visit_for(&s, &s.kader, 1);
    let a = sign(&s, &visit, &Params::default());
    let paid = submit(&s, &visit, &a).unwrap().unwrap();

    // Weeks later nobody has settled the payout. A new visit that reuses the
    // public nonce must not overwrite it, or its held share would be lost.
    let payout_key = DataKey::Payout(visit.nonce.clone());
    let ttl = env.as_contract(&s.contract, || {
        env.storage().persistent().get_ttl(&payout_key)
    });
    for _ in 0..40 {
        env.ledger()
            .set_sequence_number(env.ledger().sequence() + DAY_IN_LEDGERS);
        next_day(&s);
    }
    assert!(40 * DAY_IN_LEDGERS > ttl, "the payout record has expired");
    assert!(s.client.is_used(&visit.nonce));
    let reuse = Visit {
        beacon: s.client.beacon().unwrap(),
        ..visit.clone()
    };
    let b = sign(&s, &reuse, &Params::default());
    assert_eq!(submit(&s, &reuse, &b), contract_err(Error::NonceUsed));
    let payout = s.client.get_payout(&visit.nonce).unwrap();
    assert_eq!(payout.held, paid.held);
    assert_eq!(payout.status, PayoutStatus::Open);
    assert_eq!(s.client.reserved(), paid.held);
}

#[test]
fn a_wrong_price_cannot_push_a_payment_above_the_cap() {
    let env = Env::default();
    let s = setup(&env, FUNDING);
    let visit = visit_for(&s, &s.kader, 1);
    let a = sign(&s, &visit, &Params::default());

    // An operator posts a price that makes one visit worth 3x the tariff.
    s.oracle.set_price(&(3 * IDR_PRICE), &NOW);
    assert_eq!(s.client.try_quote(), Err(Ok(Error::PriceOutOfBounds)));
    assert_eq!(
        submit(&s, &visit, &a),
        contract_err(Error::PriceOutOfBounds)
    );
    assert!(!s.client.is_used(&visit.nonce));
    assert_eq!(s.token.balance(&s.kader), 0);

    // Exactly at the cap still pays.
    s.oracle.set_price(&(2 * IDR_PRICE), &NOW);
    let paid = submit(&s, &visit, &a).unwrap().unwrap();
    assert_eq!(paid.total, MAX_VISIT_PAYOUT);
}

#[test]
fn only_the_operator_posts_the_beacon_once_a_day() {
    let env = Env::default();
    let s = setup(&env, FUNDING);
    let value = BytesN::from_array(&env, &[0x11; 32]);
    assert_eq!(
        s.client.mock_all_auths().try_post_beacon(&value),
        Err(Ok(Error::BeaconAlreadyPosted))
    );

    env.ledger().set_timestamp(NOW + DAY_IN_SECONDS);
    let attacker = Address::generate(&env);
    let result = s
        .client
        .mock_auths(&[MockAuth {
            address: &attacker,
            invoke: &MockAuthInvoke {
                contract: &s.contract,
                fn_name: "post_beacon",
                args: (value.clone(),).into_val(&env),
                sub_invokes: &[],
            },
        }])
        .try_post_beacon(&value);
    assert!(result.is_err());
    assert_eq!(s.client.beacon(), None);

    env.mock_all_auths();
    assert_eq!(
        s.client.post_beacon(&value),
        (NOW + DAY_IN_SECONDS) / DAY_IN_SECONDS
    );
    assert_eq!(env.auths()[0].0, s.operator);
    assert_eq!(s.client.beacon(), Some(value));
}

#[test]
fn one_paid_visit_per_patient_per_day() {
    let env = Env::default();
    let s = setup(&env, FUNDING);
    let (other_patient, other_card) = enroll_card(&s, 31);

    pay_one(&s, &s.patient, &s.card, 1);
    let again = visit_for(&s, &s.kader, 2);
    let a = sign(&s, &again, &Params::default());
    assert_eq!(submit(&s, &again, &a), contract_err(Error::DailyLimit));
    assert!(!s.client.is_used(&again.nonce));

    // Another patient the same day is fine.
    pay_one(&s, &other_patient, &other_card, 3);

    // The same patient the next day is fine.
    next_day(&s);
    pay_one(&s, &s.patient, &s.card, 4);
    assert_eq!(s.client.visits(&s.patient, &s.kader), 2);
}

// -------------------------------------------------------------- rupiah tariff

#[test]
fn tariff_is_converted_from_rupiah_at_the_oracle_price() {
    let env = Env::default();
    let s = setup(&env, FUNDING);
    assert_eq!(s.client.quote(), TARIFF);

    // 1 USD = 15,500 IDR: 1e14 / 15,500 = 6,451,612,903 (rounded down).
    let price = 6_451_612_903_i128;
    s.oracle.set_price(&price, &NOW);
    let expected = TARIFF_IDR * price * 10_000_000 / 100_000_000_000_000;
    assert_eq!(expected, 32_258_064); // 3.2258064 TUSD
    assert_eq!(s.client.quote(), expected);
    let (_, paid) = pay_one(&s, &s.patient, &s.card, 1);
    assert_eq!(paid.total, expected);
    assert_eq!(s.token.balance(&s.kader), expected);
}

#[test]
fn a_missing_or_stale_price_pays_nothing_and_keeps_the_nonce() {
    let env = Env::default();
    let s = setup(&env, FUNDING);
    let visit = visit_for(&s, &s.kader, 1);
    let a = sign(&s, &visit, &Params::default());

    s.oracle.set_price(&IDR_PRICE, &(NOW - MAX_PRICE_AGE - 1));
    assert_eq!(submit(&s, &visit, &a), contract_err(Error::StalePrice));
    s.oracle.set_price(&IDR_PRICE, &(NOW + 60));
    assert_eq!(submit(&s, &visit, &a), contract_err(Error::StalePrice));
    s.oracle.set_price(&-1, &NOW);
    assert_eq!(
        submit(&s, &visit, &a),
        contract_err(Error::PriceUnavailable)
    );
    assert!(!s.client.is_used(&visit.nonce));

    s.oracle.set_price(&IDR_PRICE, &(NOW - MAX_PRICE_AGE));
    assert_eq!(submit(&s, &visit, &a), paid_in_full(&s));
}

// ---------------------------------------------------- split payout and audits

#[test]
fn split_payout_holds_the_rest_until_the_window_ends() {
    let env = Env::default();
    let s = setup_with(&env, FUNDING, policy(&env, 7_000, 0));
    let (visit, paid) = pay_one(&s, &s.patient, &s.card, 1);
    let upfront = TARIFF * 7 / 10;
    assert_eq!(
        paid,
        PaidVisit {
            total: TARIFF,
            upfront,
            held: TARIFF - upfront,
            due: NOW + WINDOW,
        }
    );
    assert_eq!(s.token.balance(&s.kader), upfront);
    assert_eq!(s.client.reserved(), TARIFF - upfront);
    assert_eq!(
        s.client.try_settle(&visit.nonce),
        Err(Ok(Error::NotSettleable))
    );

    env.ledger().set_timestamp(NOW + WINDOW);
    assert_eq!(
        s.client.try_settle(&visit.nonce),
        Err(Ok(Error::NotSettleable))
    );
    env.ledger().set_timestamp(NOW + WINDOW + 1);
    // Anyone can settle: no authorization is involved.
    assert_eq!(s.client.settle(&visit.nonce), PayoutStatus::Released);
    assert!(env.auths().is_empty());
    assert_eq!(s.token.balance(&s.kader), TARIFF);
    assert_eq!(s.client.reserved(), 0);
    assert_eq!(
        s.client.try_settle(&visit.nonce),
        Err(Ok(Error::NotSettleable))
    );
    assert_eq!(
        s.client.try_settle(&BytesN::from_array(&env, &[0xee; 16])),
        Err(Ok(Error::PayoutNotFound))
    );
}

fn sign_audit(s: &Setup, nonce: &BytesN<16>, auditor: &Address, p: &Params) -> Assertion {
    sign_challenge(s, &s.card, &s.client.audit_challenge(nonce, auditor), p)
}

fn pass(s: &Setup, nonce: &BytesN<16>, auditor: &Address, a: &Assertion) -> Result<i128, Error> {
    s.env.mock_all_auths();
    let result = s
        .client
        .try_pass_audit(nonce, auditor, &a.auth_data, &a.client_data_json, &a.sig);
    s.env.set_auths(&[]);
    match result {
        Ok(Ok(amount)) => Ok(amount),
        Err(Ok(e)) => Err(e),
        other => panic!("unexpected {other:?}"),
    }
}

#[test]
fn an_audited_visit_pays_the_held_share_after_a_possession_check() {
    let env = Env::default();
    let s = setup_with(&env, FUNDING, policy(&env, 7_000, BPS));
    let (visit, paid) = pay_one(&s, &s.patient, &s.card, 1);
    assert!(drawn(&s, &visit.nonce));
    let held = paid.held;
    let payout = s.client.get_payout(&visit.nonce).unwrap();
    assert_eq!(payout.status, PayoutStatus::Open);

    // Not releasable by waiting.
    env.ledger().set_timestamp(NOW + WINDOW / 2);
    assert_eq!(
        s.client.try_settle(&visit.nonce),
        Err(Ok(Error::NotSettleable))
    );

    let a = sign_audit(
        &s,
        &visit.nonce,
        &s.auditor,
        &Params {
            counter: 1,
            ..Params::default()
        },
    );
    env.mock_all_auths();
    let released = s.client.pass_audit(
        &visit.nonce,
        &s.auditor,
        &a.auth_data,
        &a.client_data_json,
        &a.sig,
    );
    assert_eq!(env.auths()[0].0, s.auditor);
    env.set_auths(&[]);
    assert_eq!(released, held);
    assert_eq!(s.token.balance(&s.kader), TARIFF);
    assert_eq!(s.client.reserved(), 0);
    assert_eq!(
        s.client.get_payout(&visit.nonce).unwrap().status,
        PayoutStatus::Released
    );
    // The audit tap advanced the card's counter.
    assert_eq!(s.client.get_patient(&s.patient).unwrap().counter, 1);
    // The same audit tap cannot be used twice.
    assert_eq!(
        pass(&s, &visit.nonce, &s.auditor, &a),
        Err(Error::NotSettleable)
    );
}

#[test]
fn an_audit_tap_must_sign_this_audit_and_come_from_a_registered_auditor() {
    let env = Env::default();
    let s = setup_with(&env, FUNDING, policy(&env, 7_000, BPS));
    let (visit, _) = pay_one(&s, &s.patient, &s.card, 1);
    assert_ne!(
        s.client.audit_challenge(&visit.nonce, &s.auditor),
        s.client.challenge(&visit)
    );

    // The visit's own assertion is not an audit tap.
    let visit_tap = sign(&s, &visit, &Params::default());
    assert_eq!(
        pass(&s, &visit.nonce, &s.auditor, &visit_tap),
        Err(Error::BadClientData)
    );
    // A tap signed for another auditor.
    let auditor2 = Address::generate(&env);
    env.mock_all_auths();
    s.client.register_auditor(&auditor2);
    env.set_auths(&[]);
    let for_auditor2 = sign_audit(&s, &visit.nonce, &auditor2, &Params::default());
    assert_eq!(
        pass(&s, &visit.nonce, &s.auditor, &for_auditor2),
        Err(Error::BadClientData)
    );
    // An unregistered auditor.
    let stranger = Address::generate(&env);
    let for_stranger = sign_audit(&s, &visit.nonce, &stranger, &Params::default());
    assert_eq!(
        pass(&s, &visit.nonce, &stranger, &for_stranger),
        Err(Error::AuditorNotRegistered)
    );
    // A tap from another card.
    let other_card = sign_challenge(
        &s,
        &card(42),
        &s.client.audit_challenge(&visit.nonce, &s.auditor),
        &Params::default(),
    );
    s.env.mock_all_auths();
    assert!(s
        .client
        .try_pass_audit(
            &visit.nonce,
            &s.auditor,
            &other_card.auth_data,
            &other_card.client_data_json,
            &other_card.sig,
        )
        .is_err());
    s.env.set_auths(&[]);
    assert_eq!(s.client.reserved(), visit_held(&s, &visit));
}

fn visit_held(s: &Setup, visit: &Visit) -> i128 {
    s.client.get_payout(&visit.nonce).unwrap().held
}

#[test]
fn an_expired_audit_returns_the_held_share_to_the_program() {
    let env = Env::default();
    let s = setup_with(&env, FUNDING, policy(&env, 7_000, BPS));
    let (visit, paid) = pay_one(&s, &s.patient, &s.card, 1);
    let a = sign_audit(&s, &visit.nonce, &s.auditor, &Params::default());

    env.ledger().set_timestamp(NOW + WINDOW + 1);
    assert_eq!(
        pass(&s, &visit.nonce, &s.auditor, &a),
        Err(Error::AuditWindowClosed)
    );
    assert_eq!(s.client.settle(&visit.nonce), PayoutStatus::Failed);
    assert_eq!(s.token.balance(&s.kader), paid.upfront);
    assert_eq!(s.token.balance(&s.contract), FUNDING - paid.upfront);
    assert_eq!(s.client.reserved(), 0);
    assert_eq!(
        s.client.try_settle(&visit.nonce),
        Err(Ok(Error::NotSettleable))
    );
}

#[test]
fn an_auditor_can_fail_an_audit() {
    let env = Env::default();
    let s = setup_with(&env, FUNDING, policy(&env, 7_000, BPS));
    let (visit, paid) = pay_one(&s, &s.patient, &s.card, 1);

    let stranger = Address::generate(&env);
    assert_eq!(
        s.client
            .mock_all_auths()
            .try_fail_audit(&visit.nonce, &stranger),
        Err(Ok(Error::AuditorNotRegistered))
    );
    env.mock_all_auths();
    s.client.fail_audit(&visit.nonce, &s.auditor);
    assert_eq!(env.auths()[0].0, s.auditor);
    env.set_auths(&[]);
    assert_eq!(
        s.client.get_payout(&visit.nonce).unwrap().status,
        PayoutStatus::Failed
    );
    assert_eq!(s.client.reserved(), 0);
    env.ledger().set_timestamp(NOW + WINDOW + 1);
    assert_eq!(
        s.client.try_settle(&visit.nonce),
        Err(Ok(Error::NotSettleable))
    );
    assert_eq!(s.token.balance(&s.kader), paid.upfront);
}

#[test]
fn held_funds_are_not_spent_on_new_visits() {
    let env = Env::default();
    // Enough for one visit and a half: half of the first stays reserved.
    let s = setup_with(&env, TARIFF * 3 / 2, policy(&env, 5_000, 0));
    let (other_patient, other_card) = enroll_card(&s, 31);
    pay_one(&s, &s.patient, &s.card, 1);
    assert_eq!(s.client.reserved(), TARIFF / 2);
    assert_eq!(s.token.balance(&s.contract), TARIFF);

    let v = visit_of(&s, &other_patient, &s.kader, 2);
    let a = sign_with(&s, &other_card, &v, &Params::default());
    assert_eq!(submit(&s, &v, &a), contract_err(Error::InsufficientFunds));
    assert!(!s.client.is_used(&v.nonce));
}

#[test]
fn the_audit_lottery_draws_about_the_configured_share() {
    let env = Env::default();
    env.cost_estimate().budget().reset_unlimited();
    let s = setup_with(&env, FUNDING, policy(&env, 7_000, 5_000));
    let mut audited = 0;
    let draws = 40;
    for seed in 100..100 + draws {
        let (patient, card) = enroll_card(&s, seed);
        let (visit, _) = pay_one(&s, &patient, &card, seed);
        if drawn(&s, &visit.nonce) {
            audited += 1;
        }
    }
    // A fair coin lands in 8..=32 out of 40 with probability above 0.9999.
    assert!((8..=32).contains(&audited), "audited {audited} of {draws}");
}

struct Observed {
    drawn: bool,
    resources: soroban_sdk::testutils::cost_estimate::InvocationResources,
    paid: PaidVisit,
    view: (i128, u64, PayoutStatus),
    event_audit: bool,
}

/// One visit on a fresh program that audits never (rate 0) or always (rate 100%).
fn observe_visit(audit_rate_bps: u32, wasm: Option<&[u8]>) -> Observed {
    let env = Env::default();
    let s = setup_inner(&env, FUNDING, policy(&env, 7_000, audit_rate_bps), wasm);
    let visit = visit_for(&s, &s.kader, 1);
    let a = sign(&s, &visit, &Params::default());
    let paid = s
        .client
        .record_visit(&visit, &a.auth_data, &a.client_data_json, &a.sig);
    let resources = env.cost_estimate().resources();
    let events = env.events().all().filter_by_contract(&s.contract);
    let event_audit = events.events().iter().any(|e| {
        let expected = VisitPaid {
            kader: s.kader.clone(),
            patient: s.patient.clone(),
            service: SERVICE_TB,
            nonce: visit.nonce.clone(),
            total: paid.total,
            upfront: paid.upfront,
            held: paid.held,
            audit: true,
        };
        *e == expected.to_xdr(&env, &s.contract)
    });
    let view = s.client.get_payout(&visit.nonce).unwrap();
    Observed {
        drawn: drawn(&s, &visit.nonce),
        resources,
        paid,
        view: (view.held, view.due, view.status),
        event_audit,
    }
}

fn assert_draw_is_hidden_and_free(wasm: Option<&[u8]>) {
    let never = observe_visit(0, wasm);
    let always = observe_visit(BPS, wasm);
    assert!(!never.drawn && always.drawn);
    // Off-chain readers learn the draw from the event.
    assert!(!never.event_audit && always.event_audit);
    // A calling contract sees the same return value and the same view...
    assert_eq!(never.paid, always.paid);
    assert_eq!(never.view, always.view);
    // ...and both outcomes meter exactly the same resources, so limits set at
    // simulation cannot be tuned to make only the audited outcome fail.
    assert_eq!(never.resources, always.resources);
}

#[test]
fn the_audit_draw_is_hidden_from_callers_and_costs_the_same_either_way() {
    assert_draw_is_hidden_and_free(None);
}

/// The same check with the program running as Wasm, which also meters VM
/// instructions. Needs `stellar contract build` first; CI runs it after the build
/// with `cargo test -- --ignored`.
#[test]
#[ignore = "needs target/wasm32v1-none/release/care_program.wasm"]
fn the_audit_draw_costs_the_same_in_the_built_wasm() {
    let path = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../target/wasm32v1-none/release/care_program.wasm"
    );
    let wasm = std::fs::read(path).expect("build the Wasm first: stellar contract build");
    assert_draw_is_hidden_and_free(Some(&wasm));
}

// ------------------------------------------------------------ outcome bonus

fn attest(s: &Setup, clinician: &Address, kader: &Address, outcome: u32) -> Result<i128, Error> {
    s.env.mock_all_auths();
    let result = s
        .client
        .try_attest_outcome(clinician, &s.patient, kader, &outcome);
    s.env.set_auths(&[]);
    match result {
        Ok(Ok(amount)) => Ok(amount),
        Err(Ok(e)) => Err(e),
        other => panic!("unexpected {other:?}"),
    }
}

#[test]
fn a_clinician_attested_outcome_pays_the_bonus_once() {
    let env = Env::default();
    let s = setup(&env, FUNDING);
    pay_one(&s, &s.patient, &s.card, 1);
    // One visit is below the minimum of two.
    assert_eq!(
        attest(&s, &s.clinician, &s.kader, OUTCOME_CURED),
        Err(Error::NotEligible)
    );
    next_day(&s);
    pay_one(&s, &s.patient, &s.card, 2);
    let before = s.token.balance(&s.kader);

    assert_eq!(
        attest(&s, &s.clinician, &s.kader2, OUTCOME_CURED),
        Err(Error::NotEligible)
    );
    assert_eq!(
        attest(&s, &s.clinician, &s.kader, 9),
        Err(Error::InvalidOutcome)
    );
    let stranger = Address::generate(&env);
    assert_eq!(
        attest(&s, &stranger, &s.kader, OUTCOME_CURED),
        Err(Error::ClinicianNotRegistered)
    );

    env.mock_all_auths();
    let bonus = s
        .client
        .attest_outcome(&s.clinician, &s.patient, &s.kader, &OUTCOME_CURED);
    assert_eq!(env.auths()[0].0, s.clinician);
    env.set_auths(&[]);
    assert_eq!(bonus, BONUS);
    assert_eq!(s.token.balance(&s.kader), before + BONUS);
    assert_eq!(s.client.outcome(&s.patient), Some(OUTCOME_CURED));
    assert_eq!(
        attest(&s, &s.clinician, &s.kader, OUTCOME_TREATMENT_COMPLETED),
        Err(Error::BonusAlreadyPaid)
    );
}

// -------------------------------------------------------- funds and rollback

#[test]
fn low_contract_balance_fails_without_consuming_the_nonce() {
    let env = Env::default();
    let s = setup(&env, TARIFF - 1);
    let visit = visit_for(&s, &s.kader, 1);
    let a = sign(
        &s,
        &visit,
        &Params {
            counter: 1,
            ..Params::default()
        },
    );

    assert_eq!(
        submit(&s, &visit, &a),
        contract_err(Error::InsufficientFunds)
    );
    assert!(!s.client.is_used(&visit.nonce));
    assert_eq!(s.client.get_patient(&s.patient).unwrap().counter, 0);
    assert_eq!(s.token.balance(&s.kader), 0);
    assert_eq!(s.token.balance(&s.contract), TARIFF - 1);

    // Once the donor tops up, the very same signed visit pays out.
    env.mock_all_auths();
    s.sac.mint(&s.contract, &1);
    env.set_auths(&[]);
    assert_eq!(submit(&s, &visit, &a), paid_in_full(&s));
    assert_eq!(s.token.balance(&s.kader), TARIFF);
}

// ------------------------------------------------------------- admin surface

#[test]
fn non_admin_cannot_register_a_kader() {
    let env = Env::default();
    let s = setup(&env, FUNDING);
    let attacker = Address::generate(&env);
    for fn_name in ["register_kader", "register_auditor", "register_clinician"] {
        let invoke = MockAuthInvoke {
            contract: &s.contract,
            fn_name,
            args: (attacker.clone(),).into_val(&env),
            sub_invokes: &[],
        };
        let auths = [MockAuth {
            address: &attacker,
            invoke: &invoke,
        }];
        let client = s.client.mock_auths(&auths);
        let failed = match fn_name {
            "register_kader" => client.try_register_kader(&attacker).is_err(),
            "register_auditor" => client.try_register_auditor(&attacker).is_err(),
            _ => client.try_register_clinician(&attacker).is_err(),
        };
        assert!(failed, "{fn_name}");
    }
    assert!(!s.client.is_kader(&attacker));
    assert!(!s.client.is_auditor(&attacker));
    assert!(!s.client.is_clinician(&attacker));
}

#[test]
fn non_admin_cannot_enroll_a_card() {
    let env = Env::default();
    let s = setup(&env, FUNDING);
    let attacker = Address::generate(&env);
    let handle = BytesN::from_array(&env, &[0xee; 32]);
    let pubkey = pubkey_of(&env, &card(42));
    let cred = Bytes::from_slice(&env, b"attacker-card");
    let result = s
        .client
        .mock_auths(&[MockAuth {
            address: &attacker,
            invoke: &MockAuthInvoke {
                contract: &s.contract,
                fn_name: "enroll",
                args: (handle.clone(), pubkey.clone(), cred.clone()).into_val(&env),
                sub_invokes: &[],
            },
        }])
        .try_enroll(&handle, &pubkey, &cred);
    assert!(result.is_err());
    assert_eq!(s.client.get_patient(&handle), None);
}

#[test]
fn admin_calls_require_the_admin_signature() {
    let env = Env::default();
    let s = setup(&env, FUNDING);
    env.mock_all_auths();
    let kader3 = Address::generate(&env);
    s.client.register_kader(&kader3);
    assert_eq!(env.auths()[0].0, s.admin);
    assert!(s.client.is_kader(&kader3));
}

#[test]
fn enroll_rejects_bad_keys_and_duplicates() {
    let env = Env::default();
    let s = setup(&env, FUNDING);
    env.mock_all_auths();
    let handle = BytesN::from_array(&env, &[0xee; 32]);
    let cred = Bytes::from_slice(&env, b"c");
    let mut compressed_style = pubkey_of(&env, &card(42)).to_array();
    compressed_style[0] = 0x02;
    assert_eq!(
        s.client
            .try_enroll(&handle, &BytesN::from_array(&env, &compressed_style), &cred),
        Err(Ok(Error::InvalidPublicKey))
    );
    assert_eq!(
        s.client
            .try_enroll(&s.patient, &pubkey_of(&env, &card(42)), &cred),
        Err(Ok(Error::AlreadyEnrolled))
    );
    // The original card is untouched.
    assert_eq!(
        s.client.get_patient(&s.patient).unwrap().pubkey,
        pubkey_of(&env, &s.card)
    );
}

fn deploy_with_policy(env: &Env, policy: Policy) {
    let a = Address::generate(env);
    env.register(
        CareProgram,
        (
            a.clone(),
            a.clone(),
            a.clone(),
            a,
            BytesN::from_array(env, &[0; 32]),
            policy,
        ),
    );
}

#[test]
#[should_panic(expected = "Error(Contract, #8)")]
fn constructor_rejects_a_zero_tariff() {
    let env = Env::default();
    let p = Policy {
        tariff_fiat: 0,
        ..policy(&env, BPS, 0)
    };
    deploy_with_policy(&env, p);
}

#[test]
#[should_panic(expected = "Error(Contract, #23)")]
fn constructor_rejects_shares_above_one_hundred_percent() {
    let env = Env::default();
    let p = Policy {
        upfront_bps: BPS + 1,
        ..policy(&env, BPS, 0)
    };
    deploy_with_policy(&env, p);
}

#[test]
#[should_panic(expected = "Error(Contract, #23)")]
fn constructor_rejects_an_end_date_that_has_passed() {
    let env = Env::default();
    env.ledger().set_timestamp(NOW);
    let p = Policy {
        ends_at: NOW,
        ..policy(&env, BPS, 0)
    };
    deploy_with_policy(&env, p);
}

#[test]
fn views_report_configuration_and_state() {
    let env = Env::default();
    let s = setup(&env, FUNDING);
    let config = s.client.config();
    assert_eq!(config.admin, s.admin);
    assert_eq!(config.operator, s.operator);
    assert_eq!(config.token, s.token.address);
    assert_eq!(config.oracle, s.oracle.address);
    assert_eq!(
        config.policy,
        Policy {
            donor: s.donor.clone(),
            ..policy(&env, BPS, 0)
        }
    );
    assert_eq!(config.rp_id_hash.to_array(), sha256(RP_ID.as_bytes()));
    assert_eq!(s.client.today(), NOW / DAY_IN_SECONDS);
    assert!(s.client.is_kader(&s.kader));
    assert!(s.client.is_auditor(&s.auditor));
    assert!(s.client.is_clinician(&s.clinician));
    assert!(!s.client.is_kader(&Address::generate(&env)));
    let record = s.client.get_patient(&s.patient).unwrap();
    assert_eq!(record.pubkey, pubkey_of(&env, &s.card));
    assert_eq!(record.cred_id, Bytes::from_slice(&env, b"credential-1"));
    assert_eq!(record.counter, 0);
    assert!(!s.client.is_used(&BytesN::from_array(&env, &[1; 16])));
    assert_eq!(s.client.reserved(), 0);
    assert_eq!(s.client.outcome(&s.patient), None);
}

#[test]
fn record_visit_extends_ttls() {
    let env = Env::default();
    let s = setup(&env, FUNDING);
    let visit = visit_for(&s, &s.kader, 1);
    let a = sign(&s, &visit, &Params::default());
    assert_eq!(submit(&s, &visit, &a), paid_in_full(&s));

    env.as_contract(&s.contract, || {
        let p = env.storage().persistent();
        for key in [
            DataKey::Kader(s.kader.clone()),
            DataKey::Patient(s.patient.clone()),
        ] {
            assert_eq!(p.get_ttl(&key), PERSISTENT_BUMP_TO);
        }
        let visits = DataKey::Visits(PatientKader {
            patient: s.patient.clone(),
            kader: s.kader.clone(),
        });
        assert_eq!(p.get_ttl(&visits), VISITS_TTL);
        // The payout only needs to outlive its window and settlement.
        assert_eq!(
            p.get_ttl(&DataKey::Payout(visit.nonce.clone())),
            PAYOUT_TTL + (WINDOW / LEDGER_SECONDS) as u32
        );
        // Daily entries are temporary: the signature only works on its day.
        let t = env.storage().temporary();
        assert_eq!(
            t.get_ttl(&DataKey::PaidToday(PatientDay {
                patient: s.patient.clone(),
                day: NOW / DAY_IN_SECONDS,
            })),
            TEMPORARY_TTL
        );
        assert_eq!(env.storage().instance().get_ttl(), INSTANCE_BUMP_TO);
    });
}

// ------------------------------------------- patients represented by an account

/// Enrolls a patient without a card, represented by `account`. In these tests
/// the account is a plain address whose authorization is mocked; the
/// delegation to a caregiver's card is tested in `patient_account`.
fn enroll_account(s: &Setup, seed: u8) -> (BytesN<32>, Address) {
    let account = Address::generate(s.env);
    let handle = BytesN::from_array(s.env, &[seed; 32]);
    s.env.mock_all_auths();
    s.client.enroll_account(&handle, &account);
    s.env.set_auths(&[]);
    (handle, account)
}

fn account_authorizes<'a>(
    s: &'a Setup,
    account: &'a Address,
    fn_name: &'a str,
    args: soroban_sdk::Vec<soroban_sdk::Val>,
) {
    s.env.mock_auths(&[MockAuth {
        address: account,
        invoke: &MockAuthInvoke {
            contract: &s.contract,
            fn_name,
            args,
            sub_invokes: &[],
        },
    }]);
}

#[test]
fn a_patient_account_authorizes_visits_for_a_patient_without_a_card() {
    use soroban_sdk::testutils::{AuthorizedFunction, AuthorizedInvocation};
    let env = Env::default();
    let s = setup_with(&env, FUNDING, policy(&env, 7_000, 0));
    let (patient, account) = enroll_account(&s, 50);
    assert_eq!(s.client.patient_account(&patient), Some(account.clone()));
    let visit = visit_of(&s, &patient, &s.kader, 1);

    // Without the account's authorization nothing is paid.
    assert!(s.client.try_record_visit_for(&visit).is_err());
    assert_eq!(s.token.balance(&s.kader), 0);

    // An authorization for this visit does not pay a different kader.
    let swapped = Visit {
        kader: s.kader2.clone(),
        ..visit.clone()
    };
    account_authorizes(
        &s,
        &account,
        "record_visit_for",
        (visit.clone(),).into_val(&env),
    );
    assert!(s.client.try_record_visit_for(&swapped).is_err());
    assert_eq!(s.token.balance(&s.kader2), 0);

    account_authorizes(
        &s,
        &account,
        "record_visit_for",
        (visit.clone(),).into_val(&env),
    );
    let paid = s.client.record_visit_for(&visit);
    assert_eq!(
        env.auths(),
        std::vec![(
            account.clone(),
            AuthorizedInvocation {
                function: AuthorizedFunction::Contract((
                    s.contract.clone(),
                    Symbol::new(&env, "record_visit_for"),
                    (visit.clone(),).into_val(&env),
                )),
                sub_invocations: std::vec![],
            }
        )]
    );
    assert_eq!(paid.total, TARIFF);
    assert_eq!(s.token.balance(&s.kader), paid.upfront);
    assert_eq!(s.client.reserved(), paid.held);
    assert_eq!(s.client.visits(&patient, &s.kader), 1);

    // The same checks as a card tap: replay and the daily limit.
    account_authorizes(
        &s,
        &account,
        "record_visit_for",
        (visit.clone(),).into_val(&env),
    );
    assert_eq!(
        s.client.try_record_visit_for(&visit),
        Err(Ok(Error::NonceUsed))
    );
    let second = visit_of(&s, &patient, &s.kader, 2);
    account_authorizes(
        &s,
        &account,
        "record_visit_for",
        (second.clone(),).into_val(&env),
    );
    assert_eq!(
        s.client.try_record_visit_for(&second),
        Err(Ok(Error::DailyLimit))
    );
}

#[test]
fn a_handle_is_enrolled_with_a_card_or_with_an_account_not_both() {
    let env = Env::default();
    let s = setup(&env, FUNDING);
    let (patient, account) = enroll_account(&s, 51);
    env.mock_all_auths();
    assert_eq!(
        s.client.try_enroll_account(&s.patient, &account),
        Err(Ok(Error::AlreadyEnrolled))
    );
    assert_eq!(
        s.client
            .try_enroll(&patient, &pubkey_of(&env, &card(51)), &Bytes::new(&env)),
        Err(Ok(Error::AlreadyEnrolled))
    );
    // Each path accepts only its own kind of patient.
    let card_visit = visit_for(&s, &s.kader, 1);
    assert_eq!(
        s.client.try_record_visit_for(&card_visit),
        Err(Ok(Error::PatientNotEnrolled))
    );
    let account_visit = visit_of(&s, &patient, &s.kader, 2);
    let a = sign(&s, &account_visit, &Params::default());
    assert_eq!(
        submit(&s, &account_visit, &a),
        contract_err(Error::PatientNotEnrolled)
    );

    // Only the admin enrolls.
    env.set_auths(&[]);
    let stranger = BytesN::from_array(&env, &[52; 32]);
    assert!(s.client.try_enroll_account(&stranger, &account).is_err());
}

#[test]
fn an_audit_for_an_account_patient_needs_the_accounts_authorization() {
    let env = Env::default();
    let s = setup_with(&env, FUNDING, policy(&env, 7_000, BPS));
    let (patient, account) = enroll_account(&s, 53);
    let visit = visit_of(&s, &patient, &s.kader, 1);
    account_authorizes(
        &s,
        &account,
        "record_visit_for",
        (visit.clone(),).into_val(&env),
    );
    let paid = s.client.record_visit_for(&visit);
    assert!(drawn(&s, &visit.nonce));

    let args: soroban_sdk::Vec<soroban_sdk::Val> =
        (visit.nonce.clone(), s.auditor.clone()).into_val(&env);
    // The auditor alone cannot pass it.
    env.mock_auths(&[MockAuth {
        address: &s.auditor,
        invoke: &MockAuthInvoke {
            contract: &s.contract,
            fn_name: "pass_audit_for",
            args: args.clone(),
            sub_invokes: &[],
        },
    }]);
    assert!(s
        .client
        .try_pass_audit_for(&visit.nonce, &s.auditor)
        .is_err());

    env.mock_auths(&[
        MockAuth {
            address: &s.auditor,
            invoke: &MockAuthInvoke {
                contract: &s.contract,
                fn_name: "pass_audit_for",
                args: args.clone(),
                sub_invokes: &[],
            },
        },
        MockAuth {
            address: &account,
            invoke: &MockAuthInvoke {
                contract: &s.contract,
                fn_name: "pass_audit_for",
                args,
                sub_invokes: &[],
            },
        },
    ]);
    assert_eq!(s.client.pass_audit_for(&visit.nonce, &s.auditor), paid.held);
    assert_eq!(s.token.balance(&s.kader), TARIFF);
    assert_eq!(s.client.reserved(), 0);
    assert_eq!(
        s.client.get_payout(&visit.nonce).unwrap().status,
        PayoutStatus::Released
    );
}

/// Pays a visit through `record_visit_for`, authorized by the patient's account.
fn pay_for_account(s: &Setup, patient: &BytesN<32>, account: &Address, nonce: u8) -> PaidVisit {
    let visit = visit_of(s, patient, &s.kader, nonce);
    account_authorizes(
        s,
        account,
        "record_visit_for",
        (visit.clone(),).into_val(s.env),
    );
    let paid = s.client.record_visit_for(&visit);
    s.env.set_auths(&[]);
    paid
}

#[test]
fn a_patient_enrolled_through_a_caregiver_earns_the_outcome_bonus_once() {
    let env = Env::default();
    let s = setup(&env, FUNDING);
    let (patient, account) = enroll_account(&s, 54);
    pay_for_account(&s, &patient, &account, 1);
    env.mock_all_auths();
    // One visit is below the minimum of two, as for a card.
    assert_eq!(
        s.client
            .try_attest_outcome(&s.clinician, &patient, &s.kader, &OUTCOME_CURED),
        Err(Ok(Error::NotEligible))
    );
    next_day(&s);
    pay_for_account(&s, &patient, &account, 2);
    let before = s.token.balance(&s.kader);

    env.mock_all_auths();
    assert_eq!(
        s.client
            .attest_outcome(&s.clinician, &patient, &s.kader, &OUTCOME_CURED),
        BONUS
    );
    assert_eq!(s.token.balance(&s.kader) - before, BONUS);
    assert_eq!(s.client.outcome(&patient), Some(OUTCOME_CURED));
    assert_eq!(
        s.client
            .try_attest_outcome(&s.clinician, &patient, &s.kader, &OUTCOME_CURED),
        Err(Ok(Error::BonusAlreadyPaid))
    );
}

// ------------------------------------------------- revocation and unspent funds

#[test]
fn a_revoked_card_cannot_sign_and_its_replacement_keeps_the_handles_limits() {
    let env = Env::default();
    let s = setup_with(&env, FUNDING, policy(&env, 7_000, BPS));
    let (audited, _) = pay_one(&s, &s.patient, &s.card, 1);
    let audit_tap = sign_audit(&s, &audited.nonce, &s.auditor, &Params::default());

    env.mock_all_auths();
    s.client.revoke_patient(&s.patient);
    assert_eq!(env.auths()[0].0, s.admin);
    assert_eq!(s.client.get_patient(&s.patient), None);
    assert_eq!(
        s.client.try_revoke_patient(&s.patient),
        Err(Ok(Error::PatientNotEnrolled))
    );
    env.set_auths(&[]);

    // The lost card signs neither visits nor audits, and earns no bonus.
    next_day(&s);
    let visit = visit_for(&s, &s.kader, 2);
    let old_card = sign(&s, &visit, &Params::default());
    assert_eq!(
        submit(&s, &visit, &old_card),
        contract_err(Error::PatientNotEnrolled)
    );
    assert_eq!(
        attest(&s, &s.clinician, &s.kader, OUTCOME_CURED),
        Err(Error::PatientNotEnrolled)
    );
    env.ledger().set_timestamp(NOW + 1);
    assert_eq!(
        pass(&s, &audited.nonce, &s.auditor, &audit_tap),
        Err(Error::PatientNotEnrolled)
    );

    // The desk enrolls a replacement under the same handle.
    let replacement = card(77);
    env.mock_all_auths();
    s.client.enroll(
        &s.patient,
        &pubkey_of(&env, &replacement),
        &Bytes::from_slice(&env, b"credential-2"),
    );
    env.set_auths(&[]);
    // It does not buy a second visit on a day already paid.
    let again = visit_for(&s, &s.kader, 3);
    let tap = sign_with(&s, &replacement, &again, &Params::default());
    assert_eq!(submit(&s, &again, &tap), contract_err(Error::DailyLimit));

    env.ledger().set_timestamp(NOW + DAY_IN_SECONDS);
    assert!(submit(&s, &visit, &old_card).is_err());
    let tap = sign_with(&s, &replacement, &visit, &Params::default());
    assert!(submit(&s, &visit, &tap).is_ok());
    // The visits made with the lost card still count for this patient.
    assert_eq!(s.client.visits(&s.patient, &s.kader), 2);
}

#[test]
fn a_revoked_patient_account_cannot_authorize_visits() {
    let env = Env::default();
    let s = setup(&env, FUNDING);
    let (patient, account) = enroll_account(&s, 55);
    env.mock_all_auths();
    s.client.revoke_patient(&patient);
    assert_eq!(s.client.patient_account(&patient), None);
    let visit = visit_of(&s, &patient, &s.kader, 1);
    account_authorizes(
        &s,
        &account,
        "record_visit_for",
        (visit.clone(),).into_val(&env),
    );
    assert_eq!(
        s.client.try_record_visit_for(&visit),
        Err(Ok(Error::PatientNotEnrolled))
    );
    // The handle can move to a card.
    env.mock_all_auths();
    s.client.enroll(
        &patient,
        &pubkey_of(&env, &card(55)),
        &Bytes::from_slice(&env, b"c"),
    );
    assert!(s.client.get_patient(&patient).is_some());
}

#[test]
fn removed_staff_lose_their_role_and_held_shares_still_settle() {
    let env = Env::default();
    let s = setup_with(&env, FUNDING, policy(&env, 7_000, 0));
    let (visit, paid) = pay_one(&s, &s.patient, &s.card, 1);

    env.mock_all_auths();
    s.client.remove_kader(&s.kader);
    assert_eq!(env.auths()[0].0, s.admin);
    s.client.remove_auditor(&s.auditor);
    s.client.remove_clinician(&s.clinician);
    assert!(!s.client.is_kader(&s.kader));
    assert_eq!(
        s.client.try_remove_kader(&s.kader),
        Err(Ok(Error::KaderNotRegistered))
    );
    assert_eq!(
        s.client.try_remove_auditor(&s.auditor),
        Err(Ok(Error::AuditorNotRegistered))
    );
    assert_eq!(
        s.client.try_remove_clinician(&s.clinician),
        Err(Ok(Error::ClinicianNotRegistered))
    );
    assert_eq!(
        s.client.try_fail_audit(&visit.nonce, &s.auditor),
        Err(Ok(Error::AuditorNotRegistered))
    );
    env.set_auths(&[]);
    assert_eq!(
        attest(&s, &s.clinician, &s.kader, OUTCOME_CURED),
        Err(Error::ClinicianNotRegistered)
    );

    // Work already done is still paid; new visits are not.
    env.ledger().set_timestamp(NOW + WINDOW + 1);
    assert_eq!(s.client.settle(&visit.nonce), PayoutStatus::Released);
    assert_eq!(s.token.balance(&s.kader), paid.total);
    next_day(&s);
    let next = visit_for(&s, &s.kader, 2);
    let tap = sign(&s, &next, &Params::default());
    assert_eq!(
        submit(&s, &next, &tap),
        contract_err(Error::KaderNotRegistered)
    );

    // Registering again restores the role.
    env.mock_all_auths();
    s.client.register_kader(&s.kader);
    env.set_auths(&[]);
    assert!(submit(&s, &next, &tap).is_ok());
}

#[test]
fn only_the_admin_revokes_and_removes() {
    let env = Env::default();
    let s = setup(&env, FUNDING);
    let attacker = Address::generate(&env);
    for (fn_name, arg) in [
        ("remove_kader", s.kader.to_val()),
        ("remove_auditor", s.auditor.to_val()),
        ("remove_clinician", s.clinician.to_val()),
        ("revoke_patient", s.patient.to_val()),
    ] {
        let invoke = MockAuthInvoke {
            contract: &s.contract,
            fn_name,
            args: soroban_sdk::vec![&env, arg],
            sub_invokes: &[],
        };
        let auths = [MockAuth {
            address: &attacker,
            invoke: &invoke,
        }];
        let client = s.client.mock_auths(&auths);
        let failed = match fn_name {
            "remove_kader" => client.try_remove_kader(&s.kader).is_err(),
            "remove_auditor" => client.try_remove_auditor(&s.auditor).is_err(),
            "remove_clinician" => client.try_remove_clinician(&s.clinician).is_err(),
            _ => client.try_revoke_patient(&s.patient).is_err(),
        };
        assert!(failed, "{fn_name}");
    }
    assert!(s.client.is_kader(&s.kader));
    assert!(s.client.is_auditor(&s.auditor));
    assert!(s.client.is_clinician(&s.clinician));
    assert!(s.client.get_patient(&s.patient).is_some());
}

#[test]
fn only_the_donor_withdraws_unspent_funds_and_only_after_the_end_date() {
    let env = Env::default();
    let s = setup_with(&env, FUNDING, policy(&env, 7_000, 0));
    env.mock_all_auths();
    assert_eq!(
        s.client.try_withdraw_unspent(),
        Err(Ok(Error::ProgramNotEnded))
    );
    env.ledger().set_timestamp(ENDS_AT - 1);
    assert_eq!(
        s.client.try_withdraw_unspent(),
        Err(Ok(Error::ProgramNotEnded))
    );

    // A visit made just before the end holds a share for the kader.
    s.oracle.set_price(&IDR_PRICE, &(ENDS_AT - 1));
    s.client.post_beacon(&BytesN::from_array(&env, &[9; 32]));
    env.set_auths(&[]);
    let (visit, paid) = pay_one(&s, &s.patient, &s.card, 1);

    env.ledger().set_timestamp(ENDS_AT);
    // Nobody else can start the withdrawal, not even the admin.
    env.mock_auths(&[MockAuth {
        address: &s.admin,
        invoke: &MockAuthInvoke {
            contract: &s.contract,
            fn_name: "withdraw_unspent",
            args: ().into_val(&env),
            sub_invokes: &[],
        },
    }]);
    assert!(s.client.try_withdraw_unspent().is_err());

    env.mock_all_auths();
    let returned = s.client.withdraw_unspent();
    assert_eq!(env.auths()[0].0, s.donor);
    assert_eq!(returned, FUNDING - paid.total);
    assert_eq!(s.token.balance(&s.donor), returned);
    // What is left is exactly the held share, and the donor cannot take it.
    assert_eq!(s.token.balance(&s.contract), paid.held);
    assert_eq!(
        s.client.try_withdraw_unspent(),
        Err(Ok(Error::InsufficientFunds))
    );
    env.set_auths(&[]);
    env.ledger().set_timestamp(ENDS_AT + WINDOW);
    assert_eq!(s.client.settle(&visit.nonce), PayoutStatus::Released);
    assert_eq!(s.token.balance(&s.kader), paid.total);
    assert_eq!(s.token.balance(&s.contract), 0);
}

#[test]
fn a_held_share_that_fails_its_audit_after_the_end_goes_back_to_the_donor() {
    let env = Env::default();
    let s = setup_with(&env, TARIFF, policy(&env, 7_000, BPS));
    let (visit, paid) = pay_one(&s, &s.patient, &s.card, 1);
    env.ledger().set_timestamp(ENDS_AT);
    env.mock_all_auths();
    assert_eq!(
        s.client.try_withdraw_unspent(),
        Err(Ok(Error::InsufficientFunds))
    );
    assert_eq!(s.client.settle(&visit.nonce), PayoutStatus::Failed);
    assert_eq!(s.client.withdraw_unspent(), paid.held);
    assert_eq!(s.token.balance(&s.donor), paid.held);
}
