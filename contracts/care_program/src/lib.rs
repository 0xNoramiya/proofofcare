//! care_program: pays a community health worker (kader) only when the patient's
//! own FIDO2 card or security key signs the visit.
//!
//! The card's WebAuthn assertion is the only authority `record_visit` accepts.
//! There is no `require_auth` on that path: anyone may relay a signed visit, and
//! the payee is fixed by the signed `Visit`, so relaying cannot redirect funds.
//!
//! Around that flow:
//! - Daily beacon: the operator posts a random value each day and every visit
//!   must carry it, so a card cannot sign visits ahead for days not yet begun.
//! - At most one paid visit per patient per day.
//! - Rupiah tariff: the tariff is set in rupiah and converted to token units at
//!   payment time through a SEP-40 price oracle.
//! - Split payout: a share is paid at once, the rest is held for an audit window.
//! - Audit lottery: each visit is drawn for audit with a set probability. The
//!   held share of an audited visit is released only after a registered auditor
//!   obtains a fresh tap from the patient's card (a possession check). An audit
//!   that fails or expires returns the held share to the program. The draw is
//!   published only in the `VisitPaid` event, which contracts cannot read, and
//!   both outcomes cost the same, so a caller cannot abort the transaction when
//!   drawn and retry until it is not.
//! - Outcome bonus: a registered clinician attests a treatment outcome, which
//!   pays a one-time bonus to a kader who served the patient.
//! - Revocation: the admin can revoke a lost card and remove departed staff.
//! - Unspent funds: after the program's end date the donor can withdraw what is
//!   not held for open payouts.
#![no_std]

#[cfg(test)]
use proof_webauthn::b64;
mod oracle;
#[cfg(test)]
mod test;
mod webauthn;

pub use oracle::{Asset, PriceData};

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, panic_with_error,
    token::TokenClient, xdr::ToXdr, Address, Bytes, BytesN, Env, Symbol,
};

const DAY_IN_LEDGERS: u32 = 17_280;
const DAY_IN_SECONDS: u64 = 86_400;
const INSTANCE_BUMP_THRESHOLD: u32 = 7 * DAY_IN_LEDGERS;
const INSTANCE_BUMP_TO: u32 = 30 * DAY_IN_LEDGERS;
const PERSISTENT_BUMP_THRESHOLD: u32 = 30 * DAY_IN_LEDGERS;
const PERSISTENT_BUMP_TO: u32 = 120 * DAY_IN_LEDGERS;
/// Daily entries (beacon, per-patient limit) only matter for their own day.
const TEMPORARY_TTL: u32 = 2 * DAY_IN_LEDGERS;
/// A payout record only needs to outlive its audit window and settlement.
const PAYOUT_TTL: u32 = 30 * DAY_IN_LEDGERS;
/// Visit counts feed the outcome bonus at the end of treatment; every visit
/// extends them again.
const VISITS_TTL: u32 = 60 * DAY_IN_LEDGERS;
const LEDGER_SECONDS: u64 = 5;
const BPS: u32 = 10_000;

/// Treatment outcome codes a clinician can attest (WHO TB outcome definitions).
pub const OUTCOME_CURED: u32 = 1;
pub const OUTCOME_TREATMENT_COMPLETED: u32 = 2;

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
    /// Today's beacon, as posted by the operator.
    pub beacon: BytesN<32>,
}

/// What the patient's card signs when an auditor checks that the patient still
/// holds it.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AuditCheck {
    pub visit_nonce: BytesN<16>,
    pub auditor: Address,
}

/// Everything a card can sign, tagged so one kind can never pass for another.
/// A visit is signed together with the UTC day it is made on, so its signature
/// is worthless on any other day.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum Statement {
    Visit(u64, Visit),
    Audit(AuditCheck),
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

/// Program parameters, fixed at deployment.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Policy {
    /// Tariff per paid visit, in whole units of `fiat` (e.g. rupiah).
    pub tariff_fiat: i128,
    /// One-time outcome bonus, in whole units of `fiat`. Zero disables bonuses.
    pub bonus_fiat: i128,
    /// SEP-40 symbol of the tariff currency, e.g. "IDR".
    pub fiat: Symbol,
    /// Oldest oracle price accepted, in seconds.
    pub max_price_age: u64,
    /// Share of each visit paid immediately, in basis points.
    pub upfront_bps: u32,
    /// Probability that a visit is drawn for audit, in basis points.
    pub audit_rate_bps: u32,
    /// Seconds after a visit during which the held share waits for an audit.
    pub audit_window: u64,
    /// Paid visits a kader needs with a patient before an outcome bonus.
    pub min_visits_for_bonus: u32,
    /// Most one visit can pay in token units, whatever the oracle says. Bounds
    /// the damage of a wrong or manipulated price.
    pub max_visit_payout: i128,
    /// Most one outcome bonus can pay in token units.
    pub max_bonus_payout: i128,
    /// Who may withdraw what is left once the program has ended.
    pub donor: Address,
    /// The program's end date (ledger seconds). Until then the donor cannot
    /// withdraw anything.
    pub ends_at: u64,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Config {
    pub admin: Address,
    /// Posts the daily beacon. Has no access to funds.
    pub operator: Address,
    pub token: Address,
    /// SEP-40 price oracle for `policy.fiat`, based in the token's currency.
    pub oracle: Address,
    pub rp_id_hash: BytesN<32>,
    pub policy: Policy,
}

#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum PayoutStatus {
    /// Waiting for the window to end or for a possession check.
    Open,
    Released,
    /// Audit failed or expired: the held share went back to the program.
    Failed,
}

/// The held share of one paid visit, as stored.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Payout {
    pub kader: Address,
    pub patient: BytesN<32>,
    pub held: i128,
    pub due: u64,
    /// Drawn for audit. A bool, so both outcomes take the same bytes.
    pub audit: bool,
    pub status: PayoutStatus,
}

/// The public view of a payout. Leaves out the draw: a contract calling
/// `record_visit` must not be able to read it in the same transaction.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PayoutView {
    pub kader: Address,
    pub patient: BytesN<32>,
    pub held: i128,
    pub due: u64,
    pub status: PayoutStatus,
}

/// Returned by `record_visit`. The audit draw is only in the `VisitPaid` event.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PaidVisit {
    /// Tariff in token units at today's price.
    pub total: i128,
    /// Paid to the kader now.
    pub upfront: i128,
    /// Held until the audit window ends or the audit passes.
    pub held: i128,
    /// When the audit window ends (ledger seconds).
    pub due: u64,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PatientDay {
    pub patient: BytesN<32>,
    pub day: u64,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PatientKader {
    pub patient: BytesN<32>,
    pub kader: Address,
}

/// One key enum for the whole contract, so no two entries can share a key.
#[contracttype]
#[derive(Clone)]
enum DataKey {
    Config,
    /// Token units held for open payouts (instance).
    Reserved,
    Kader(Address),
    Auditor(Address),
    Clinician(Address),
    Patient(BytesN<32>),
    /// One per paid visit, keyed by its nonce. Its existence marks the nonce
    /// used: persistent entries are archived, never deleted, so a nonce stays
    /// used after the record's TTL ends.
    Payout(BytesN<16>),
    /// The account that authorizes visits for a patient without a card.
    PatientAccount(BytesN<32>),
    /// Paid visits per patient and kader.
    Visits(PatientKader),
    /// Outcome attested for a patient (one bonus per patient).
    Bonus(BytesN<32>),
    /// Beacon for a UTC day (temporary).
    Beacon(u64),
    /// A patient was paid for today (temporary).
    PaidToday(PatientDay),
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
    /// The token transfer failed, e.g. the kader has no trustline. Nothing is consumed.
    TransferFailed = 11,
    /// The visit does not carry today's beacon, or none was posted today.
    BadBeacon = 12,
    /// This patient already had a paid visit today.
    DailyLimit = 13,
    AuditorNotRegistered = 14,
    PayoutNotFound = 15,
    /// The payout is not in a state, or not yet at a time, that allows this call.
    NotSettleable = 16,
    AuditWindowClosed = 17,
    ClinicianNotRegistered = 18,
    BonusAlreadyPaid = 19,
    /// The kader has too few paid visits with this patient for a bonus.
    NotEligible = 20,
    PriceUnavailable = 21,
    StalePrice = 22,
    InvalidPolicy = 23,
    /// Unreserved program balance is below the amount due. Nothing is consumed.
    InsufficientFunds = 24,
    BeaconAlreadyPosted = 25,
    InvalidOutcome = 26,
    /// The converted amount is above the policy's cap for one payment.
    PriceOutOfBounds = 27,
    /// The donor can withdraw only after the program's end date.
    ProgramNotEnded = 28,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct VisitPaid {
    #[topic]
    pub kader: Address,
    #[topic]
    pub patient: BytesN<32>,
    pub service: u32,
    pub nonce: BytesN<16>,
    pub total: i128,
    pub upfront: i128,
    pub held: i128,
    /// Drawn for audit. Events are visible off-chain only.
    pub audit: bool,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PayoutReleased {
    #[topic]
    pub kader: Address,
    pub nonce: BytesN<16>,
    pub amount: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AuditPassed {
    #[topic]
    pub auditor: Address,
    pub nonce: BytesN<16>,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AuditFailed {
    pub nonce: BytesN<16>,
    /// True if the window ran out, false if an auditor failed it.
    pub expired: bool,
    pub amount: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct BeaconPosted {
    pub day: u64,
    pub value: BytesN<32>,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct OutcomeAttested {
    #[topic]
    pub clinician: Address,
    #[topic]
    pub patient: BytesN<32>,
    pub kader: Address,
    pub outcome: u32,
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
pub struct AuditorRegistered {
    #[topic]
    pub auditor: Address,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ClinicianRegistered {
    #[topic]
    pub clinician: Address,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PatientEnrolled {
    #[topic]
    pub patient: BytesN<32>,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PatientRevoked {
    #[topic]
    pub patient: BytesN<32>,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct KaderRemoved {
    #[topic]
    pub kader: Address,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AuditorRemoved {
    #[topic]
    pub auditor: Address,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ClinicianRemoved {
    #[topic]
    pub clinician: Address,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct UnspentWithdrawn {
    #[topic]
    pub donor: Address,
    pub amount: i128,
}

#[contract]
pub struct CareProgram;

#[contractimpl]
impl CareProgram {
    pub fn __constructor(
        env: Env,
        admin: Address,
        operator: Address,
        token: Address,
        oracle: Address,
        rp_id_hash: BytesN<32>,
        policy: Policy,
    ) {
        if policy.tariff_fiat <= 0 {
            panic_with_error!(&env, Error::InvalidTariff);
        }
        if policy.bonus_fiat < 0
            || policy.upfront_bps > BPS
            || policy.audit_rate_bps > BPS
            || policy.audit_window == 0
            || policy.max_price_age == 0
            || policy.max_visit_payout <= 0
            || policy.max_bonus_payout < 0
            || policy.ends_at <= env.ledger().timestamp()
        {
            panic_with_error!(&env, Error::InvalidPolicy);
        }
        let config = Config {
            admin,
            operator,
            token,
            oracle,
            rp_id_hash,
            policy,
        };
        env.storage().instance().set(&DataKey::Config, &config);
        env.storage().instance().set(&DataKey::Reserved, &0_i128);
        bump_instance(&env);
    }

    // ------------------------------------------------------------- admin

    /// Admin only. Registering an already registered kader is a no-op.
    pub fn register_kader(env: Env, kader: Address) {
        load_config(&env).admin.require_auth();
        set_flag(&env, DataKey::Kader(kader.clone()));
        KaderRegistered { kader }.publish(&env);
    }

    /// Admin only. Auditors run possession checks on visits drawn for audit.
    pub fn register_auditor(env: Env, auditor: Address) {
        load_config(&env).admin.require_auth();
        set_flag(&env, DataKey::Auditor(auditor.clone()));
        AuditorRegistered { auditor }.publish(&env);
    }

    /// Admin only. Clinicians attest treatment outcomes.
    pub fn register_clinician(env: Env, clinician: Address) {
        load_config(&env).admin.require_auth();
        set_flag(&env, DataKey::Clinician(clinician.clone()));
        ClinicianRegistered { clinician }.publish(&env);
    }

    /// Admin only. The kader can no longer be named in a visit or earn a
    /// bonus. Shares already held for past visits still settle.
    pub fn remove_kader(env: Env, kader: Address) -> Result<(), Error> {
        load_config(&env).admin.require_auth();
        remove_flag(
            &env,
            DataKey::Kader(kader.clone()),
            Error::KaderNotRegistered,
        )?;
        KaderRemoved { kader }.publish(&env);
        Ok(())
    }

    /// Admin only. The auditor can no longer pass or fail audits.
    pub fn remove_auditor(env: Env, auditor: Address) -> Result<(), Error> {
        load_config(&env).admin.require_auth();
        remove_flag(
            &env,
            DataKey::Auditor(auditor.clone()),
            Error::AuditorNotRegistered,
        )?;
        AuditorRemoved { auditor }.publish(&env);
        Ok(())
    }

    /// Admin only. The clinician can no longer attest outcomes.
    pub fn remove_clinician(env: Env, clinician: Address) -> Result<(), Error> {
        load_config(&env).admin.require_auth();
        remove_flag(
            &env,
            DataKey::Clinician(clinician.clone()),
            Error::ClinicianNotRegistered,
        )?;
        ClinicianRemoved { clinician }.publish(&env);
        Ok(())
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
        if is_enrolled(&env, &patient) {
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

    /// Enrolls a patient who is represented by an account (for example a
    /// `patient_account` that delegates to caregivers' cards) instead of a
    /// card of their own. Visits for this patient go through `record_visit_for`.
    pub fn enroll_account(env: Env, patient: BytesN<32>, account: Address) -> Result<(), Error> {
        load_config(&env).admin.require_auth();
        if is_enrolled(&env, &patient) {
            return Err(Error::AlreadyEnrolled);
        }
        let key = DataKey::PatientAccount(patient.clone());
        env.storage().persistent().set(&key, &account);
        bump_persistent(&env, &key);
        bump_instance(&env);
        PatientEnrolled { patient }.publish(&env);
        Ok(())
    }

    /// Admin only. Revokes a lost card, or a patient account: it can no longer
    /// sign visits or audits. The handle can then be enrolled again with a
    /// replacement. Its daily limit, visit counts and bonus stay with the
    /// handle, so a replacement does not reset them.
    pub fn revoke_patient(env: Env, patient: BytesN<32>) -> Result<(), Error> {
        load_config(&env).admin.require_auth();
        if !is_enrolled(&env, &patient) {
            return Err(Error::PatientNotEnrolled);
        }
        let persistent = env.storage().persistent();
        persistent.remove(&DataKey::Patient(patient.clone()));
        persistent.remove(&DataKey::PatientAccount(patient.clone()));
        bump_instance(&env);
        PatientRevoked { patient }.publish(&env);
        Ok(())
    }

    /// The account that authorizes visits for `patient`, if enrolled that way.
    pub fn patient_account(env: Env, patient: BytesN<32>) -> Option<Address> {
        env.storage()
            .persistent()
            .get(&DataKey::PatientAccount(patient))
    }

    // ---------------------------------------------------------- operator

    /// Operator only. Posts today's beacon (UTC day). One per day.
    pub fn post_beacon(env: Env, value: BytesN<32>) -> Result<u64, Error> {
        load_config(&env).operator.require_auth();
        let day = today(&env);
        let key = DataKey::Beacon(day);
        let temporary = env.storage().temporary();
        if temporary.has(&key) {
            return Err(Error::BeaconAlreadyPosted);
        }
        temporary.set(&key, &value);
        temporary.extend_ttl(&key, TEMPORARY_TTL, TEMPORARY_TTL);
        bump_instance(&env);
        BeaconPosted { day, value }.publish(&env);
        Ok(day)
    }

    // ------------------------------------------------------------- visits

    /// The 32 bytes the card signs for a visit made today:
    /// sha256(contract address XDR || Statement::Visit(today, visit) XDR).
    /// Clients obtain it by simulating this function, so they never re-encode.
    pub fn challenge(env: Env, visit: Visit) -> BytesN<32> {
        compute_challenge(&env, &Statement::Visit(today(&env), visit))
    }

    /// Pays `visit.kader` if the enrolled card signed this exact visit.
    /// Checks run in a fixed order so each failure maps to one error code:
    /// 1 kader, 2 patient, 3 nonce, 4 beacon, 5 daily limit, 6 RP ID,
    /// 7 user present, 8 client data, 9 counter, 10 signature, 11 price and funds.
    pub fn record_visit(
        env: Env,
        visit: Visit,
        auth_data: Bytes,
        client_data_json: Bytes,
        sig: BytesN<64>,
    ) -> Result<PaidVisit, Error> {
        let config = load_config(&env);
        bump_instance(&env);
        let persistent = env.storage().persistent();

        // 1. Kader registered.
        check_kader(&env, &visit.kader)?;

        // 2. Patient enrolled with a card.
        let patient_key = DataKey::Patient(visit.patient.clone());
        let mut record: PatientRecord = persistent
            .get(&patient_key)
            .ok_or(Error::PatientNotEnrolled)?;
        bump_persistent(&env, &patient_key);

        // 3-5. Nonce unused, today's beacon, no paid visit for this patient today.
        let day = check_visit_day(&env, &visit)?;

        // 6-10. The card's assertion over this visit.
        let challenge = compute_challenge(&env, &Statement::Visit(day, visit.clone()));
        let counter_advanced = webauthn::verify(
            &env,
            &config.rp_id_hash,
            &mut record,
            &challenge,
            &auth_data,
            &client_data_json,
            &sig,
        )?;

        // 11. Today's tariff in token units, covered by unreserved funds.
        let total = visit_total(&env, &config)?;

        // Effects. Any error below rolls all of them back.
        if counter_advanced {
            persistent.set(&patient_key, &record);
        }
        pay_visit(&env, &config, visit, day, total)
    }

    /// Pays a visit for a patient represented by a patient account instead of
    /// a card: someone who cannot tap, such as a child or a bedridden adult.
    /// The account must authorize this exact visit. A `patient_account`
    /// contract does so by delegating (CAP-71) to a caregiver's registered
    /// card. Every other check and the payment are the same as `record_visit`.
    pub fn record_visit_for(env: Env, visit: Visit) -> Result<PaidVisit, Error> {
        let config = load_config(&env);
        bump_instance(&env);

        // 1. Kader registered.
        check_kader(&env, &visit.kader)?;

        // 2. Patient enrolled with an account.
        let account_key = DataKey::PatientAccount(visit.patient.clone());
        let account: Address = env
            .storage()
            .persistent()
            .get(&account_key)
            .ok_or(Error::PatientNotEnrolled)?;
        bump_persistent(&env, &account_key);

        // 3-5. Nonce unused, today's beacon, no paid visit for this patient today.
        let day = check_visit_day(&env, &visit)?;

        // 6-10. The patient account authorizes this visit (its arguments).
        account.require_auth();

        // 11. Today's tariff in token units, covered by unreserved funds.
        let total = visit_total(&env, &config)?;
        pay_visit(&env, &config, visit, day, total)
    }

    // ------------------------------------------------------------- audits

    /// The 32 bytes the patient's card signs for an audit possession check.
    pub fn audit_challenge(env: Env, visit_nonce: BytesN<16>, auditor: Address) -> BytesN<32> {
        compute_challenge(
            &env,
            &Statement::Audit(AuditCheck {
                visit_nonce,
                auditor,
            }),
        )
    }

    /// A registered auditor, with the patient, obtains a fresh tap from the
    /// patient's card. Releases the held share to the kader.
    pub fn pass_audit(
        env: Env,
        visit_nonce: BytesN<16>,
        auditor: Address,
        auth_data: Bytes,
        client_data_json: Bytes,
        sig: BytesN<64>,
    ) -> Result<i128, Error> {
        let config = load_config(&env);
        bump_instance(&env);
        let persistent = env.storage().persistent();
        let payout = open_audit(&env, &visit_nonce, &auditor)?;
        let patient_key = DataKey::Patient(payout.patient.clone());
        let mut record: PatientRecord = persistent
            .get(&patient_key)
            .ok_or(Error::PatientNotEnrolled)?;
        let challenge = compute_challenge(
            &env,
            &Statement::Audit(AuditCheck {
                visit_nonce: visit_nonce.clone(),
                auditor: auditor.clone(),
            }),
        );
        if webauthn::verify(
            &env,
            &config.rp_id_hash,
            &mut record,
            &challenge,
            &auth_data,
            &client_data_json,
            &sig,
        )? {
            persistent.set(&patient_key, &record);
        }
        release_audit(&env, &config, payout, visit_nonce, auditor)
    }

    /// `pass_audit` for a patient represented by a patient account: the
    /// account authorizes this audit (the visit nonce and the auditor), by
    /// delegating to a caregiver's card that is tapped again for the auditor.
    pub fn pass_audit_for(
        env: Env,
        visit_nonce: BytesN<16>,
        auditor: Address,
    ) -> Result<i128, Error> {
        let config = load_config(&env);
        bump_instance(&env);
        let payout = open_audit(&env, &visit_nonce, &auditor)?;
        let account: Address = env
            .storage()
            .persistent()
            .get(&DataKey::PatientAccount(payout.patient.clone()))
            .ok_or(Error::PatientNotEnrolled)?;
        account.require_auth();
        release_audit(&env, &config, payout, visit_nonce, auditor)
    }

    /// A registered auditor records a failed possession check. The held share
    /// returns to the program.
    pub fn fail_audit(env: Env, visit_nonce: BytesN<16>, auditor: Address) -> Result<(), Error> {
        bump_instance(&env);
        if !has_flag(&env, &DataKey::Auditor(auditor.clone())) {
            return Err(Error::AuditorNotRegistered);
        }
        auditor.require_auth();
        let payout_key = DataKey::Payout(visit_nonce.clone());
        let mut payout: Payout = env
            .storage()
            .persistent()
            .get(&payout_key)
            .ok_or(Error::PayoutNotFound)?;
        if payout.status != PayoutStatus::Open || !payout.audit {
            return Err(Error::NotSettleable);
        }
        payout.status = PayoutStatus::Failed;
        env.storage().persistent().set(&payout_key, &payout);
        set_reserved(&env, reserved(&env) - payout.held);
        AuditFailed {
            nonce: visit_nonce,
            expired: false,
            amount: payout.held,
        }
        .publish(&env);
        Ok(())
    }

    /// Anyone, after the audit window: releases a held share that was not drawn
    /// for audit, or fails an audit that never happened.
    pub fn settle(env: Env, visit_nonce: BytesN<16>) -> Result<PayoutStatus, Error> {
        let config = load_config(&env);
        bump_instance(&env);
        let payout_key = DataKey::Payout(visit_nonce.clone());
        let mut payout: Payout = env
            .storage()
            .persistent()
            .get(&payout_key)
            .ok_or(Error::PayoutNotFound)?;
        if payout.status != PayoutStatus::Open || env.ledger().timestamp() <= payout.due {
            return Err(Error::NotSettleable);
        }
        set_reserved(&env, reserved(&env) - payout.held);
        if payout.audit {
            payout.status = PayoutStatus::Failed;
            env.storage().persistent().set(&payout_key, &payout);
            AuditFailed {
                nonce: visit_nonce,
                expired: true,
                amount: payout.held,
            }
            .publish(&env);
        } else {
            payout.status = PayoutStatus::Released;
            env.storage().persistent().set(&payout_key, &payout);
            pay(&env, &config, &payout.kader, payout.held)?;
            PayoutReleased {
                kader: payout.kader,
                nonce: visit_nonce,
                amount: payout.held,
            }
            .publish(&env);
        }
        Ok(payout.status)
    }

    // ------------------------------------------------------------ outcomes

    /// A registered clinician attests a treatment outcome for a patient. Pays
    /// the one-time bonus to `kader`, who must have enough paid visits with
    /// this patient.
    pub fn attest_outcome(
        env: Env,
        clinician: Address,
        patient: BytesN<32>,
        kader: Address,
        outcome: u32,
    ) -> Result<i128, Error> {
        let config = load_config(&env);
        bump_instance(&env);
        if !has_flag(&env, &DataKey::Clinician(clinician.clone())) {
            return Err(Error::ClinicianNotRegistered);
        }
        clinician.require_auth();
        if outcome != OUTCOME_CURED && outcome != OUTCOME_TREATMENT_COMPLETED {
            return Err(Error::InvalidOutcome);
        }
        let persistent = env.storage().persistent();
        if !is_enrolled(&env, &patient) {
            return Err(Error::PatientNotEnrolled);
        }
        if !has_flag(&env, &DataKey::Kader(kader.clone())) {
            return Err(Error::KaderNotRegistered);
        }
        let bonus_key = DataKey::Bonus(patient.clone());
        if persistent.has(&bonus_key) {
            return Err(Error::BonusAlreadyPaid);
        }
        let visits: u32 = persistent
            .get(&DataKey::Visits(PatientKader {
                patient: patient.clone(),
                kader: kader.clone(),
            }))
            .unwrap_or(0);
        if visits == 0 || visits < config.policy.min_visits_for_bonus {
            return Err(Error::NotEligible);
        }
        let amount = if config.policy.bonus_fiat > 0 {
            fiat_amount(
                &env,
                &config,
                config.policy.bonus_fiat,
                config.policy.max_bonus_payout,
            )?
        } else {
            0
        };
        ensure_available(&env, &config, amount)?;
        persistent.set(&bonus_key, &outcome);
        bump_persistent(&env, &bonus_key);
        pay(&env, &config, &kader, amount)?;
        OutcomeAttested {
            clinician,
            patient,
            kader,
            outcome,
            amount,
        }
        .publish(&env);
        Ok(amount)
    }

    // ------------------------------------------------------- unspent funds

    /// Donor only, after the program's end date. Sends the donor everything
    /// not held for open payouts. Shares still held can settle as usual, and
    /// any that return to the program can be withdrawn by calling this again.
    pub fn withdraw_unspent(env: Env) -> Result<i128, Error> {
        let config = load_config(&env);
        bump_instance(&env);
        let donor = config.policy.donor.clone();
        donor.require_auth();
        if env.ledger().timestamp() < config.policy.ends_at {
            return Err(Error::ProgramNotEnded);
        }
        let amount = available(&env, &config);
        if amount <= 0 {
            return Err(Error::InsufficientFunds);
        }
        pay(&env, &config, &donor, amount)?;
        UnspentWithdrawn { donor, amount }.publish(&env);
        Ok(amount)
    }

    // --------------------------------------------------------------- views

    /// Today's tariff in token units at the oracle's current price.
    pub fn quote(env: Env) -> Result<i128, Error> {
        let config = load_config(&env);
        fiat_amount(
            &env,
            &config,
            config.policy.tariff_fiat,
            config.policy.max_visit_payout,
        )
    }

    pub fn today(env: Env) -> u64 {
        today(&env)
    }

    /// Today's beacon, if the operator posted one.
    pub fn beacon(env: Env) -> Option<BytesN<32>> {
        env.storage().temporary().get(&DataKey::Beacon(today(&env)))
    }

    pub fn get_patient(env: Env, patient: BytesN<32>) -> Option<PatientRecord> {
        env.storage().persistent().get(&DataKey::Patient(patient))
    }

    pub fn get_payout(env: Env, visit_nonce: BytesN<16>) -> Option<PayoutView> {
        let payout: Payout = env
            .storage()
            .persistent()
            .get(&DataKey::Payout(visit_nonce))?;
        Some(PayoutView {
            kader: payout.kader,
            patient: payout.patient,
            held: payout.held,
            due: payout.due,
            status: payout.status,
        })
    }

    /// Token units held for open payouts.
    pub fn reserved(env: Env) -> i128 {
        reserved(&env)
    }

    pub fn visits(env: Env, patient: BytesN<32>, kader: Address) -> u32 {
        env.storage()
            .persistent()
            .get(&DataKey::Visits(PatientKader { patient, kader }))
            .unwrap_or(0)
    }

    /// The outcome a clinician attested for this patient, if any.
    pub fn outcome(env: Env, patient: BytesN<32>) -> Option<u32> {
        env.storage().persistent().get(&DataKey::Bonus(patient))
    }

    pub fn is_kader(env: Env, kader: Address) -> bool {
        has_flag(&env, &DataKey::Kader(kader))
    }

    pub fn is_auditor(env: Env, auditor: Address) -> bool {
        has_flag(&env, &DataKey::Auditor(auditor))
    }

    pub fn is_clinician(env: Env, clinician: Address) -> bool {
        has_flag(&env, &DataKey::Clinician(clinician))
    }

    /// Whether a visit nonce was used, that is, a payout exists for it.
    pub fn is_used(env: Env, nonce: BytesN<16>) -> bool {
        env.storage().persistent().has(&DataKey::Payout(nonce))
    }

    pub fn config(env: Env) -> Config {
        load_config(&env)
    }
}

fn load_config(env: &Env) -> Config {
    // Always present: the constructor writes it atomically at deploy time.
    env.storage().instance().get(&DataKey::Config).unwrap()
}

fn today(env: &Env) -> u64 {
    env.ledger().timestamp() / DAY_IN_SECONDS
}

fn compute_challenge(env: &Env, statement: &Statement) -> BytesN<32> {
    let mut data = env.current_contract_address().to_xdr(env);
    data.append(&statement.clone().to_xdr(env));
    env.crypto().sha256(&data).into()
}

fn fiat_amount(env: &Env, config: &Config, fiat_amount: i128, cap: i128) -> Result<i128, Error> {
    let (price, oracle_decimals) = oracle::fresh_price(
        env,
        &config.oracle,
        &config.policy.fiat,
        config.policy.max_price_age,
    )?;
    let token_decimals = TokenClient::new(env, &config.token).decimals();
    let amount = oracle::fiat_to_token(fiat_amount, &price, oracle_decimals, token_decimals)?;
    if amount <= 0 {
        return Err(Error::PriceUnavailable);
    }
    if amount > cap {
        return Err(Error::PriceOutOfBounds);
    }
    Ok(amount)
}

fn reserved(env: &Env) -> i128 {
    env.storage()
        .instance()
        .get(&DataKey::Reserved)
        .unwrap_or(0)
}

fn set_reserved(env: &Env, value: i128) {
    env.storage().instance().set(&DataKey::Reserved, &value);
}

/// The program balance not held for open payouts.
fn available(env: &Env, config: &Config) -> i128 {
    TokenClient::new(env, &config.token).balance(&env.current_contract_address()) - reserved(env)
}

/// Unreserved funds must cover `amount`.
fn ensure_available(env: &Env, config: &Config, amount: i128) -> Result<(), Error> {
    if available(env, config) < amount {
        return Err(Error::InsufficientFunds);
    }
    Ok(())
}

/// Transfers from the program. The token's own error codes would otherwise
/// surface under our numbering, hence `try_transfer`.
fn pay(env: &Env, config: &Config, to: &Address, amount: i128) -> Result<(), Error> {
    if amount <= 0 {
        return Ok(());
    }
    let result = TokenClient::new(env, &config.token).try_transfer(
        &env.current_contract_address(),
        to,
        &amount,
    );
    if !matches!(result, Ok(Ok(()))) {
        return Err(Error::TransferFailed);
    }
    Ok(())
}

fn is_enrolled(env: &Env, patient: &BytesN<32>) -> bool {
    let persistent = env.storage().persistent();
    persistent.has(&DataKey::Patient(patient.clone()))
        || persistent.has(&DataKey::PatientAccount(patient.clone()))
}

fn check_kader(env: &Env, kader: &Address) -> Result<(), Error> {
    let kader_key = DataKey::Kader(kader.clone());
    if !has_flag(env, &kader_key) {
        return Err(Error::KaderNotRegistered);
    }
    bump_persistent(env, &kader_key);
    Ok(())
}

/// Steps 3 to 5 of a visit: nonce unused, today's beacon, no paid visit for
/// this patient today. Returns today's day number.
fn check_visit_day(env: &Env, visit: &Visit) -> Result<u64, Error> {
    // 3. Nonce unused.
    if env
        .storage()
        .persistent()
        .has(&DataKey::Payout(visit.nonce.clone()))
    {
        return Err(Error::NonceUsed);
    }

    // 4. Today's beacon: the visit cannot have been signed before today began.
    let day = today(env);
    let beacon: Option<BytesN<32>> = env.storage().temporary().get(&DataKey::Beacon(day));
    if beacon.as_ref() != Some(&visit.beacon) {
        return Err(Error::BadBeacon);
    }

    // 5. One paid visit per patient per day.
    if env
        .storage()
        .temporary()
        .has(&DataKey::PaidToday(PatientDay {
            patient: visit.patient.clone(),
            day,
        }))
    {
        return Err(Error::DailyLimit);
    }
    Ok(day)
}

/// Step 11: today's tariff in token units, covered by unreserved funds.
fn visit_total(env: &Env, config: &Config) -> Result<i128, Error> {
    let total = fiat_amount(
        env,
        config,
        config.policy.tariff_fiat,
        config.policy.max_visit_payout,
    )?;
    ensure_available(env, config, total)?;
    Ok(total)
}

/// The effects of a paid visit, after every check passed. Any error rolls all
/// of them back.
fn pay_visit(
    env: &Env,
    config: &Config,
    visit: Visit,
    day: u64,
    total: i128,
) -> Result<PaidVisit, Error> {
    let persistent = env.storage().persistent();
    set_temporary(
        env,
        &DataKey::PaidToday(PatientDay {
            patient: visit.patient.clone(),
            day,
        }),
    );
    let visits_key = DataKey::Visits(PatientKader {
        patient: visit.patient.clone(),
        kader: visit.kader.clone(),
    });
    let visits: u32 = persistent.get(&visits_key).unwrap_or(0);
    persistent.set(&visits_key, &(visits + 1));
    persistent.extend_ttl(&visits_key, PERSISTENT_BUMP_THRESHOLD, VISITS_TTL);

    let policy = &config.policy;
    let upfront = total * policy.upfront_bps as i128 / BPS as i128;
    let held = total - upfront;
    // The draw comes from the network's PRNG at execution time, so
    // simulation does not reveal it. It is always made and stored as a bool:
    // both outcomes write the same keys and bytes, so resource limits set at
    // simulation cannot be tuned to make one outcome fail.
    let draw = env.prng().gen_range::<u64>(0..BPS as u64);
    let audit = draw < policy.audit_rate_bps as u64;
    let due = env.ledger().timestamp() + policy.audit_window;
    let payout_key = DataKey::Payout(visit.nonce.clone());
    persistent.set(
        &payout_key,
        &Payout {
            kader: visit.kader.clone(),
            patient: visit.patient.clone(),
            held,
            due,
            audit,
            status: PayoutStatus::Open,
        },
    );
    let window_ledgers =
        (policy.audit_window / LEDGER_SECONDS).min(PERSISTENT_BUMP_TO as u64) as u32;
    let payout_ttl = PAYOUT_TTL.saturating_add(window_ledgers);
    persistent.extend_ttl(&payout_key, payout_ttl, payout_ttl);
    set_reserved(env, reserved(env) + held);
    pay(env, config, &visit.kader, upfront)?;

    VisitPaid {
        kader: visit.kader,
        patient: visit.patient,
        service: visit.service,
        nonce: visit.nonce,
        total,
        upfront,
        held,
        audit,
    }
    .publish(env);
    Ok(PaidVisit {
        total,
        upfront,
        held,
        due,
    })
}

/// The registered auditor's checks before an audit can pass: an open payout
/// that was drawn for audit, inside its window.
fn open_audit(env: &Env, visit_nonce: &BytesN<16>, auditor: &Address) -> Result<Payout, Error> {
    if !has_flag(env, &DataKey::Auditor(auditor.clone())) {
        return Err(Error::AuditorNotRegistered);
    }
    auditor.require_auth();
    let payout: Payout = env
        .storage()
        .persistent()
        .get(&DataKey::Payout(visit_nonce.clone()))
        .ok_or(Error::PayoutNotFound)?;
    if payout.status != PayoutStatus::Open || !payout.audit {
        return Err(Error::NotSettleable);
    }
    if env.ledger().timestamp() > payout.due {
        return Err(Error::AuditWindowClosed);
    }
    Ok(payout)
}

fn release_audit(
    env: &Env,
    config: &Config,
    mut payout: Payout,
    visit_nonce: BytesN<16>,
    auditor: Address,
) -> Result<i128, Error> {
    let amount = payout.held;
    payout.status = PayoutStatus::Released;
    env.storage()
        .persistent()
        .set(&DataKey::Payout(visit_nonce.clone()), &payout);
    set_reserved(env, reserved(env) - amount);
    pay(env, config, &payout.kader, amount)?;
    AuditPassed {
        auditor,
        nonce: visit_nonce.clone(),
    }
    .publish(env);
    PayoutReleased {
        kader: payout.kader,
        nonce: visit_nonce,
        amount,
    }
    .publish(env);
    Ok(amount)
}

fn set_temporary(env: &Env, key: &DataKey) {
    let temporary = env.storage().temporary();
    temporary.set(key, &true);
    temporary.extend_ttl(key, TEMPORARY_TTL, TEMPORARY_TTL);
}

fn has_flag(env: &Env, key: &DataKey) -> bool {
    env.storage().persistent().get(key).unwrap_or(false)
}

fn set_flag(env: &Env, key: DataKey) {
    env.storage().persistent().set(&key, &true);
    bump_persistent(env, &key);
    bump_instance(env);
}

/// Removes a registration, or fails with `missing` if there is none.
fn remove_flag(env: &Env, key: DataKey, missing: Error) -> Result<(), Error> {
    if !has_flag(env, &key) {
        return Err(missing);
    }
    env.storage().persistent().remove(&key);
    bump_instance(env);
    Ok(())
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
