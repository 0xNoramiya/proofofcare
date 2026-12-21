//! An account for a patient who cannot tap a card: a child, or an adult too
//! ill to hold one. It verifies no signature of its own. `__check_auth`
//! delegates (CAP-71, Protocol 27) to the caregivers' accounts attached to the
//! authorization entry, each of which must be registered here, for example a
//! `card_account` holding the caregiver's FIDO2 card.
//!
//! The account can authorize only `record_visit_for` and `pass_audit_for` on
//! its care program, so a caregiver's tap cannot be used for anything else in
//! the patient's name.
#![no_std]

use soroban_sdk::{
    auth::{Context, CustomAccountInterface},
    contract, contracterror, contractevent, contractimpl, contracttype,
    crypto::Hash,
    Address, Env, Symbol, Vec,
};

const DAY_IN_LEDGERS: u32 = 17_280;
const BUMP_THRESHOLD: u32 = 30 * DAY_IN_LEDGERS;
const BUMP_TO: u32 = 120 * DAY_IN_LEDGERS;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    /// The authorization entry attached no delegated signers.
    NoDelegates = 1,
    /// A delegated signer is not a registered caregiver of this patient.
    UnknownDelegate = 2,
    /// The account was asked to authorize something other than a visit or an
    /// audit on its care program.
    ContextNotAllowed = 3,
}

#[contracttype]
enum DataKey {
    Admin,
    Program,
    Caregiver(Address),
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CaregiverAdded {
    #[topic]
    pub caregiver: Address,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CaregiverRemoved {
    #[topic]
    pub caregiver: Address,
}

#[contract]
pub struct PatientAccount;

#[contractimpl]
impl PatientAccount {
    /// `admin` manages the caregivers (the program's admin, at the puskesmas).
    /// `program` is the only contract this account authorizes calls to.
    pub fn __constructor(env: Env, admin: Address, program: Address, caregivers: Vec<Address>) {
        let instance = env.storage().instance();
        instance.set(&DataKey::Admin, &admin);
        instance.set(&DataKey::Program, &program);
        for caregiver in caregivers.iter() {
            add(&env, caregiver);
        }
        instance.extend_ttl(BUMP_THRESHOLD, BUMP_TO);
    }

    pub fn add_caregiver(env: Env, caregiver: Address) {
        admin(&env).require_auth();
        add(&env, caregiver);
    }

    pub fn remove_caregiver(env: Env, caregiver: Address) {
        admin(&env).require_auth();
        env.storage()
            .persistent()
            .remove(&DataKey::Caregiver(caregiver.clone()));
        CaregiverRemoved { caregiver }.publish(&env);
    }

    pub fn is_caregiver(env: Env, account: Address) -> bool {
        env.storage().persistent().has(&DataKey::Caregiver(account))
    }

    pub fn program(env: Env) -> Address {
        env.storage().instance().get(&DataKey::Program).unwrap()
    }

    pub fn admin(env: Env) -> Address {
        admin(&env)
    }
}

#[contractimpl]
impl CustomAccountInterface for PatientAccount {
    type Signature = ();
    type Error = Error;

    fn __check_auth(
        env: Env,
        _signature_payload: Hash<32>,
        _signature: (),
        auth_contexts: Vec<Context>,
    ) -> Result<(), Error> {
        // Least privilege: only visits and audits on this patient's program.
        let program = Self::program(env.clone());
        let allowed = [
            Symbol::new(&env, "record_visit_for"),
            Symbol::new(&env, "pass_audit_for"),
        ];
        for context in auth_contexts.iter() {
            match context {
                Context::Contract(call)
                    if call.contract == program && allowed.contains(&call.fn_name) => {}
                _ => return Err(Error::ContextNotAllowed),
            }
        }

        // The caregivers attached to the entry. Every one must be registered,
        // and every one must then authorize the same payload itself.
        let delegates = env.custom_account().get_delegated_signers();
        if delegates.is_empty() {
            return Err(Error::NoDelegates);
        }
        let persistent = env.storage().persistent();
        for delegate in delegates.iter() {
            let key = DataKey::Caregiver(delegate);
            if !persistent.has(&key) {
                return Err(Error::UnknownDelegate);
            }
            persistent.extend_ttl(&key, BUMP_THRESHOLD, BUMP_TO);
        }
        for delegate in delegates.iter() {
            env.custom_account().delegate_auth(&delegate);
        }
        env.storage().instance().extend_ttl(BUMP_THRESHOLD, BUMP_TO);
        Ok(())
    }
}

fn admin(env: &Env) -> Address {
    env.storage().instance().get(&DataKey::Admin).unwrap()
}

fn add(env: &Env, caregiver: Address) {
    let key = DataKey::Caregiver(caregiver.clone());
    env.storage().persistent().set(&key, &());
    env.storage()
        .persistent()
        .extend_ttl(&key, BUMP_THRESHOLD, BUMP_TO);
    CaregiverAdded { caregiver }.publish(env);
}

#[cfg(test)]
mod test;
