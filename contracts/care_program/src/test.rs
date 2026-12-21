//! Contract tests. The `p256` crate plays the patient's FIDO2 card: it signs
//! `authData || sha256(clientDataJSON)` exactly like a U2F key over NFC.
extern crate std;

use super::*;
use p256::{
    ecdsa::{signature::Signer, Signature, SigningKey},
    elliptic_curve::scalar::IsHigh,
};
use sha2::{Digest, Sha256};
use soroban_sdk::{
    testutils::{
        storage::{Instance as _, Persistent as _},
        Address as _, Events as _, MockAuth, MockAuthInvoke,
    },
    token::{StellarAssetClient, TokenClient},
    Event as _, IntoVal,
};
use std::{format, string::String, vec::Vec as StdVec};

const RP_ID: &str = "localhost";
const TARIFF: i128 = 30_000_000; // 3 TUSD, 7 decimals
const FUNDING: i128 = 10_000_000_000; // 1000 TUSD
const SERVICE_TB: u32 = 1;
const ORIGIN_KEYS: &str = r#","origin":"http://localhost:8787","crossOrigin":false"#;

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

struct Setup<'a> {
    env: &'a Env,
    contract: Address,
    client: CareProgramClient<'a>,
    token: TokenClient<'a>,
    sac: StellarAssetClient<'a>,
    admin: Address,
    kader: Address,
    kader2: Address,
    patient: BytesN<32>,
    card: SigningKey,
}

/// Deploys a SAC and the program, funds it, registers two kaders and enrolls one
/// card. Ends with auth mocking switched off: `record_visit` must need none.
fn setup(env: &Env, funding: i128) -> Setup<'_> {
    env.mock_all_auths();
    let admin = Address::generate(env);
    let issuer = Address::generate(env);
    let token_id = env.register_stellar_asset_contract_v2(issuer).address();
    let rp_id_hash = BytesN::from_array(env, &sha256(RP_ID.as_bytes()));
    let contract = env.register(
        CareProgram,
        (admin.clone(), token_id.clone(), rp_id_hash, TARIFF),
    );
    let client = CareProgramClient::new(env, &contract);
    let token = TokenClient::new(env, &token_id);
    let sac = StellarAssetClient::new(env, &token_id);
    if funding > 0 {
        sac.mint(&contract, &funding);
    }

    let kader = Address::generate(env);
    let kader2 = Address::generate(env);
    client.register_kader(&kader);
    client.register_kader(&kader2);

    let card = card(7);
    let patient = BytesN::from_array(env, &[0xab; 32]);
    client.enroll(
        &patient,
        &pubkey_of(env, &card),
        &Bytes::from_slice(env, b"credential-1"),
    );

    env.set_auths(&[]);
    Setup {
        env,
        contract,
        client,
        token,
        sac,
        admin,
        kader,
        kader2,
        patient,
        card,
    }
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

fn sign_with(s: &Setup, card: &SigningKey, visit: &Visit, p: &Params) -> Assertion {
    let challenge = s.client.challenge(visit);
    let (auth_data, client_data, sig) = assertion_raw(card, &challenge, p);
    assertion_from(s.env, &auth_data, &client_data, &sig)
}

fn sign(s: &Setup, visit: &Visit, p: &Params) -> Assertion {
    sign_with(s, &s.card, visit, p)
}

fn visit_for(s: &Setup, kader: &Address, nonce: u8) -> Visit {
    Visit {
        patient: s.patient.clone(),
        kader: kader.clone(),
        service: SERVICE_TB,
        nonce: BytesN::from_array(s.env, &[nonce; 16]),
    }
}

type TryResult = Result<Result<i128, soroban_sdk::Error>, Result<Error, soroban_sdk::InvokeError>>;

fn submit(s: &Setup, visit: &Visit, a: &Assertion) -> TryResult {
    s.client
        .try_record_visit(visit, &a.auth_data, &a.client_data_json, &a.sig)
}

fn contract_err(e: Error) -> TryResult {
    Err(Ok(e))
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
        amount: TARIFF,
    };
    assert_eq!(
        env.events().all().filter_by_contract(&s.contract),
        std::vec![expected.to_xdr(&env, &s.contract)]
    );
    assert_eq!(paid, TARIFF);
    assert_eq!(s.token.balance(&s.kader), kader_before + TARIFF);
    assert_eq!(s.token.balance(&s.contract), FUNDING - TARIFF);
    assert_eq!(s.token.balance(&s.kader2), 0);
    assert!(s.client.is_used(&visit.nonce));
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
    assert_eq!(submit(&s, &visit, &a), Ok(Ok(TARIFF)));
}

#[test]
fn user_verification_flag_is_not_required_but_allowed() {
    let env = Env::default();
    let s = setup(&env, FUNDING);
    // UP only (what Android NFC produces).
    let v1 = visit_for(&s, &s.kader, 1);
    let a1 = sign(&s, &v1, &Params::default());
    assert_eq!(submit(&s, &v1, &a1), Ok(Ok(TARIFF)));
    // UP + UV.
    let v2 = visit_for(&s, &s.kader, 2);
    let a2 = sign(
        &s,
        &v2,
        &Params {
            flags: 0x05,
            ..Params::default()
        },
    );
    assert_eq!(submit(&s, &v2, &a2), Ok(Ok(TARIFF)));
}

// ------------------------------------------------------------ replay, binding

#[test]
fn replaying_the_same_signature_fails_with_nonce_used() {
    let env = Env::default();
    let s = setup(&env, FUNDING);
    let visit = visit_for(&s, &s.kader, 1);
    let a = sign(&s, &visit, &Params::default());
    assert_eq!(submit(&s, &visit, &a), Ok(Ok(TARIFF)));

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

#[test]
fn challenge_is_deterministic_and_bound_to_the_contract_address() {
    let env = Env::default();
    let s = setup(&env, FUNDING);
    let visit = visit_for(&s, &s.kader, 1);
    assert_eq!(s.client.challenge(&visit), s.client.challenge(&visit));

    let other = env.register(
        CareProgram,
        (
            s.admin.clone(),
            s.token.address.clone(),
            BytesN::from_array(&env, &sha256(RP_ID.as_bytes())),
            TARIFF,
        ),
    );
    let other_client = CareProgramClient::new(&env, &other);
    assert_ne!(other_client.challenge(&visit), s.client.challenge(&visit));
}

#[test]
fn a_signature_for_one_program_cannot_be_spent_at_another() {
    let env = Env::default();
    let s = setup(&env, FUNDING);
    let visit = visit_for(&s, &s.kader, 1);
    let a = sign(&s, &visit, &Params::default());

    // A second program with the same admin, kader, patient and card.
    env.mock_all_auths();
    let other = env.register(
        CareProgram,
        (
            s.admin.clone(),
            s.token.address.clone(),
            BytesN::from_array(&env, &sha256(RP_ID.as_bytes())),
            TARIFF,
        ),
    );
    let other_client = CareProgramClient::new(&env, &other);
    s.sac.mint(&other, &FUNDING);
    other_client.register_kader(&s.kader);
    other_client.enroll(
        &s.patient,
        &pubkey_of(&env, &s.card),
        &Bytes::from_slice(&env, b"credential-1"),
    );
    env.set_auths(&[]);

    assert_eq!(
        other_client.try_record_visit(&visit, &a.auth_data, &a.client_data_json, &a.sig),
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
    let with_counter = |nonce: u8, counter: u32| {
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

    assert_eq!(with_counter(1, 0), Ok(Ok(TARIFF)));
    assert_eq!(with_counter(2, 0), Ok(Ok(TARIFF)));
    assert_eq!(with_counter(3, 5), Ok(Ok(TARIFF)));
    assert_eq!(s.client.get_patient(&s.patient).unwrap().counter, 5);
    assert_eq!(
        with_counter(4, 5),
        contract_err(Error::CounterNotIncreasing)
    );
    assert_eq!(
        with_counter(5, 4),
        contract_err(Error::CounterNotIncreasing)
    );
    assert_eq!(with_counter(6, 0), Ok(Ok(TARIFF)));
    // A zero counter does not reset the stored high-water mark.
    assert_eq!(s.client.get_patient(&s.patient).unwrap().counter, 5);
    assert_eq!(
        with_counter(7, 5),
        contract_err(Error::CounterNotIncreasing)
    );
    assert_eq!(with_counter(8, 6), Ok(Ok(TARIFF)));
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
    assert_eq!(submit(&s, &visit, &a), Ok(Ok(TARIFF)));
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
    assert_eq!(submit(&s, &used, &ok), Ok(Ok(TARIFF)));

    let stranger = Address::generate(&env);
    let unknown_patient = BytesN::from_array(&env, &[0xcd; 32]);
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
        ..used.clone()
    };
    let a = sign(&s, &v, &every_fault);
    assert_eq!(submit(&s, &v, &a), contract_err(Error::KaderNotRegistered));

    // 2 beats 3..: unknown patient with a used nonce.
    let v = Visit {
        patient: unknown_patient,
        ..used.clone()
    };
    let a = sign(&s, &v, &every_fault);
    assert_eq!(submit(&s, &v, &a), contract_err(Error::PatientNotEnrolled));

    // 3 beats 4..: used nonce with bad authenticator data.
    let a = sign(&s, &used, &every_fault);
    assert_eq!(submit(&s, &used, &a), contract_err(Error::NonceUsed));

    // 4 beats 5..: bad RP ID, no UP, wrong type.
    let fresh = visit_for(&s, &s.kader, 2);
    let a = sign(&s, &fresh, &every_fault);
    assert_eq!(submit(&s, &fresh, &a), contract_err(Error::BadRpId));

    // 5 beats 6..: no UP and wrong type.
    let a = sign(
        &s,
        &fresh,
        &Params {
            rp_id: RP_ID,
            ..every_fault
        },
    );
    assert_eq!(submit(&s, &fresh, &a), contract_err(Error::UserNotPresent));

    // 6 beats 7..: wrong type with a stale counter.
    let bump = visit_for(&s, &s.kader, 3);
    let a = sign(
        &s,
        &bump,
        &Params {
            counter: 9,
            ..Params::default()
        },
    );
    assert_eq!(submit(&s, &bump, &a), Ok(Ok(TARIFF)));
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

    // 7 beats 8: stale counter with a signature from the wrong key.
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

    assert_eq!(submit(&s, &visit, &a), contract_err(Error::TransferFailed));
    assert!(!s.client.is_used(&visit.nonce));
    assert_eq!(s.client.get_patient(&s.patient).unwrap().counter, 0);
    assert_eq!(s.token.balance(&s.kader), 0);
    assert_eq!(s.token.balance(&s.contract), TARIFF - 1);

    // Once the donor tops up, the very same signed visit pays out.
    env.mock_all_auths();
    s.sac.mint(&s.contract, &1);
    env.set_auths(&[]);
    assert_eq!(submit(&s, &visit, &a), Ok(Ok(TARIFF)));
    assert_eq!(s.token.balance(&s.kader), TARIFF);
}

// ------------------------------------------------------------- admin surface

#[test]
fn non_admin_cannot_register_a_kader() {
    let env = Env::default();
    let s = setup(&env, FUNDING);
    let attacker = Address::generate(&env);
    let result = s
        .client
        .mock_auths(&[MockAuth {
            address: &attacker,
            invoke: &MockAuthInvoke {
                contract: &s.contract,
                fn_name: "register_kader",
                args: (attacker.clone(),).into_val(&env),
                sub_invokes: &[],
            },
        }])
        .try_register_kader(&attacker);
    assert!(result.is_err());
    assert!(!s.client.is_kader(&attacker));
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

#[test]
#[should_panic(expected = "Error(Contract, #8)")]
fn constructor_rejects_a_zero_tariff() {
    let env = Env::default();
    let admin = Address::generate(&env);
    let token = Address::generate(&env);
    env.register(
        CareProgram,
        (admin, token, BytesN::from_array(&env, &[0; 32]), 0_i128),
    );
}

#[test]
fn views_report_configuration_and_state() {
    let env = Env::default();
    let s = setup(&env, FUNDING);
    let config = s.client.config();
    assert_eq!(config.admin, s.admin);
    assert_eq!(config.token, s.token.address);
    assert_eq!(config.tariff, TARIFF);
    assert_eq!(config.rp_id_hash.to_array(), sha256(RP_ID.as_bytes()));
    assert!(s.client.is_kader(&s.kader));
    assert!(!s.client.is_kader(&Address::generate(&env)));
    let record = s.client.get_patient(&s.patient).unwrap();
    assert_eq!(record.pubkey, pubkey_of(&env, &s.card));
    assert_eq!(record.cred_id, Bytes::from_slice(&env, b"credential-1"));
    assert_eq!(record.counter, 0);
    assert!(!s.client.is_used(&BytesN::from_array(&env, &[1; 16])));
}

#[test]
fn record_visit_extends_ttls() {
    let env = Env::default();
    let s = setup(&env, FUNDING);
    let visit = visit_for(&s, &s.kader, 1);
    let a = sign(&s, &visit, &Params::default());
    assert_eq!(submit(&s, &visit, &a), Ok(Ok(TARIFF)));

    env.as_contract(&s.contract, || {
        let p = env.storage().persistent();
        assert_eq!(
            p.get_ttl(&DataKey::Used(visit.nonce.clone())),
            PERSISTENT_BUMP_TO
        );
        assert_eq!(
            p.get_ttl(&DataKey::Kader(s.kader.clone())),
            PERSISTENT_BUMP_TO
        );
        assert_eq!(
            p.get_ttl(&DataKey::Patient(s.patient.clone())),
            PERSISTENT_BUMP_TO
        );
        assert_eq!(env.storage().instance().get_ttl(), INSTANCE_BUMP_TO);
    });
}
