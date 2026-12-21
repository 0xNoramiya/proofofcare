//! A stub delegate that always approves stands in for a caregiver's card
//! (`card_account` has its own WebAuthn tests). A stub program exposes the two
//! allowed functions and one that is not allowed.
extern crate std;

use super::*;
use soroban_sdk::{
    contract, contractimpl,
    testutils::Address as _,
    vec,
    xdr::{
        InvokeContractArgs, ScAddress, ScVal, SorobanAddressCredentials,
        SorobanAddressCredentialsWithDelegates, SorobanAuthorizationEntry,
        SorobanAuthorizedFunction, SorobanAuthorizedInvocation, SorobanCredentials,
        SorobanDelegateSignature, StringM, VecM,
    },
    Address, Env,
};
use std::{format, vec::Vec as StdVec};

#[contracttype]
enum StubKey {
    Approved,
}

/// Approves every request and records the contexts it was asked to approve.
#[contract]
pub struct StubCard;

#[contractimpl]
impl CustomAccountInterface for StubCard {
    type Signature = ();
    type Error = Error;

    fn __check_auth(
        env: Env,
        _signature_payload: Hash<32>,
        _signature: (),
        auth_contexts: Vec<Context>,
    ) -> Result<(), Error> {
        env.storage()
            .instance()
            .set(&StubKey::Approved, &auth_contexts);
        Ok(())
    }
}

#[contract]
pub struct StubProgram;

#[contractimpl]
impl StubProgram {
    pub fn record_visit_for(account: Address) {
        account.require_auth();
    }

    pub fn withdraw(account: Address) {
        account.require_auth();
    }
}

struct Setup<'a> {
    env: &'a Env,
    admin: Address,
    program: Address,
    caregiver: Address,
    account: Address,
}

fn setup(env: &Env) -> Setup<'_> {
    let admin = Address::generate(env);
    let program = env.register(StubProgram, ());
    let caregiver = env.register(StubCard, ());
    let account = env.register(
        PatientAccount,
        (admin.clone(), program.clone(), vec![env, caregiver.clone()]),
    );
    Setup {
        env,
        admin,
        program,
        caregiver,
        account,
    }
}

/// An authorization entry for `contract.function(account)` with `delegates`
/// attached (sorted, as the host requires). No delegates means plain address
/// credentials.
fn authorize(s: &Setup, contract: &Address, function: &str, delegates: &[&Address]) {
    let account: ScAddress = s.account.clone().into();
    let address_credentials = SorobanAddressCredentials {
        address: account.clone(),
        nonce: 1,
        signature_expiration_ledger: 100,
        signature: ScVal::Void,
    };
    let mut nodes: StdVec<ScAddress> = delegates.iter().map(|d| (*d).clone().into()).collect();
    nodes.sort();
    let credentials = if nodes.is_empty() {
        SorobanCredentials::Address(address_credentials)
    } else {
        SorobanCredentials::AddressWithDelegates(SorobanAddressCredentialsWithDelegates {
            address_credentials,
            delegates: nodes
                .into_iter()
                .map(|address| SorobanDelegateSignature {
                    address,
                    signature: ScVal::Void,
                    nested_delegates: VecM::default(),
                })
                .collect::<StdVec<_>>()
                .try_into()
                .unwrap(),
        })
    };
    s.env.set_auths(&[SorobanAuthorizationEntry {
        credentials,
        root_invocation: SorobanAuthorizedInvocation {
            function: SorobanAuthorizedFunction::ContractFn(InvokeContractArgs {
                contract_address: contract.clone().into(),
                function_name: StringM::try_from(function).unwrap().into(),
                args: std::vec![ScVal::Address(account)].try_into().unwrap(),
            }),
            sub_invocations: VecM::default(),
        },
    }]);
}

/// Whether the account's `__check_auth` failed with this contract error.
fn refused_with(env: &Env, error: Error) -> bool {
    let wanted = format!("Error(Contract({}))", error as u32);
    format!("{:?}", env.host().get_diagnostic_events()).contains(&wanted)
}

#[test]
fn a_registered_caregiver_authorizes_a_visit_by_delegation() {
    let env = Env::default();
    let s = setup(&env);
    authorize(&s, &s.program, "record_visit_for", &[&s.caregiver]);
    StubProgramClient::new(&env, &s.program).record_visit_for(&s.account);

    // The patient account is what authorized the call.
    let auths = env.auths();
    assert_eq!(auths.len(), 1);
    assert_eq!(auths[0].0, s.account);

    // The caregiver's account was asked to approve the same call.
    let approved: Vec<Context> = env.as_contract(&s.caregiver, || {
        env.storage().instance().get(&StubKey::Approved).unwrap()
    });
    assert_eq!(approved.len(), 1);
    match approved.get_unchecked(0) {
        Context::Contract(call) => {
            assert_eq!(call.contract, s.program);
            assert_eq!(call.fn_name, Symbol::new(&env, "record_visit_for"));
        }
        _ => panic!("expected a contract call"),
    }
}

#[test]
fn an_unregistered_delegate_is_refused() {
    let env = Env::default();
    let s = setup(&env);
    let stranger = env.register(StubCard, ());
    authorize(&s, &s.program, "record_visit_for", &[&stranger]);
    let program = StubProgramClient::new(&env, &s.program);
    assert!(program.try_record_visit_for(&s.account).is_err());
    assert!(refused_with(&env, Error::UnknownDelegate));

    // A registered caregiver does not vouch for an unregistered one.
    authorize(
        &s,
        &s.program,
        "record_visit_for",
        &[&s.caregiver, &stranger],
    );
    assert!(program.try_record_visit_for(&s.account).is_err());
}

#[test]
fn an_entry_without_delegates_is_refused() {
    let env = Env::default();
    let s = setup(&env);
    authorize(&s, &s.program, "record_visit_for", &[]);
    let program = StubProgramClient::new(&env, &s.program);
    assert!(program.try_record_visit_for(&s.account).is_err());
    assert!(refused_with(&env, Error::NoDelegates));
}

#[test]
fn the_account_authorizes_nothing_but_visits_and_audits_on_its_program() {
    let env = Env::default();
    let s = setup(&env);
    authorize(&s, &s.program, "withdraw", &[&s.caregiver]);
    assert!(StubProgramClient::new(&env, &s.program)
        .try_withdraw(&s.account)
        .is_err());
    assert!(refused_with(&env, Error::ContextNotAllowed));

    // The same function on another contract is refused too.
    let elsewhere = env.register(StubProgram, ());
    authorize(&s, &elsewhere, "record_visit_for", &[&s.caregiver]);
    assert!(StubProgramClient::new(&env, &elsewhere)
        .try_record_visit_for(&s.account)
        .is_err());
}

#[test]
fn only_the_admin_changes_caregivers() {
    let env = Env::default();
    let s = setup(&env);
    let client = PatientAccountClient::new(&env, &s.account);
    let other = env.register(StubCard, ());
    assert!(client.try_add_caregiver(&other).is_err());

    env.mock_all_auths();
    client.add_caregiver(&other);
    assert_eq!(env.auths()[0].0, s.admin);
    assert!(client.is_caregiver(&other));
    client.remove_caregiver(&s.caregiver);
    assert!(!client.is_caregiver(&s.caregiver));
    assert_eq!(client.program(), s.program);
    assert_eq!(client.admin(), s.admin);

    // A removed caregiver can no longer authorize visits.
    authorize(&s, &s.program, "record_visit_for", &[&s.caregiver]);
    assert!(StubProgramClient::new(&env, &s.program)
        .try_record_visit_for(&s.account)
        .is_err());
    assert!(refused_with(&env, Error::UnknownDelegate));
}
