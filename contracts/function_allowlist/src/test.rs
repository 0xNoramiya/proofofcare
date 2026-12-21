extern crate std;

use soroban_sdk::{
    auth::{Context, ContractContext, CreateContractHostFnContext},
    testutils::{Address as _, BytesN as _},
    vec, Address, Bytes, BytesN, Env, String, Symbol, Vec,
};
use stellar_accounts::smart_account::{ContextRule, ContextRuleType, Signer};

use crate::{AllowlistParams, Error, FunctionAllowlist, FunctionAllowlistClient};

struct Setup {
    env: Env,
    policy: FunctionAllowlistClient<'static>,
    account: Address,
    program: Address,
    rule: ContextRule,
    officer: Signer,
}

fn setup() -> Setup {
    let env = Env::default();
    env.mock_all_auths();
    let policy = FunctionAllowlistClient::new(&env, &env.register(FunctionAllowlist, ()));
    let account = Address::generate(&env);
    let program = Address::generate(&env);
    let verifier = Address::generate(&env);
    let officer = Signer::External(verifier, Bytes::from_array(&env, &[7u8; 32]));
    let rule = ContextRule {
        id: 1,
        context_type: ContextRuleType::CallContract(program.clone()),
        name: String::from_str(&env, "Enrollment desk"),
        signers: vec![&env, officer.clone()],
        signer_ids: vec![&env, 1],
        policies: vec![&env, policy.address.clone()],
        policy_ids: vec![&env, 0],
        valid_until: None,
    };
    let functions = vec![
        &env,
        Symbol::new(&env, "enroll"),
        Symbol::new(&env, "enroll_account"),
    ];
    policy.install(&AllowlistParams { functions }, &rule, &account);
    Setup {
        env,
        policy,
        account,
        program,
        rule,
        officer,
    }
}

fn call(s: &Setup, fn_name: &str) -> Context {
    Context::Contract(ContractContext {
        contract: s.program.clone(),
        fn_name: Symbol::new(&s.env, fn_name),
        args: Vec::new(&s.env),
    })
}

#[test]
fn the_rules_signer_may_call_a_listed_function() {
    let s = setup();
    let signed = vec![&s.env, s.officer.clone()];
    s.policy
        .enforce(&call(&s, "enroll"), &signed, &s.rule, &s.account);
    s.policy
        .enforce(&call(&s, "enroll_account"), &signed, &s.rule, &s.account);
    assert_eq!(s.policy.functions(&s.account, &1).len(), 2);
}

#[test]
fn any_other_function_is_refused() {
    let s = setup();
    let signed = vec![&s.env, s.officer.clone()];
    for name in ["register_kader", "register_auditor", "register_clinician"] {
        let result = s
            .policy
            .try_enforce(&call(&s, name), &signed, &s.rule, &s.account);
        assert_eq!(result, Err(Ok(Error::FunctionNotAllowed.into())), "{name}");
    }
}

#[test]
fn every_signer_of_the_rule_must_sign() {
    let s = setup();
    let none = Vec::new(&s.env);
    let result = s
        .policy
        .try_enforce(&call(&s, "enroll"), &none, &s.rule, &s.account);
    assert_eq!(result, Err(Ok(Error::MissingSigner.into())));

    let other = Signer::External(
        Address::generate(&s.env),
        Bytes::from_array(&s.env, &[9u8; 32]),
    );
    let wrong = vec![&s.env, other];
    let result = s
        .policy
        .try_enforce(&call(&s, "enroll"), &wrong, &s.rule, &s.account);
    assert_eq!(result, Err(Ok(Error::MissingSigner.into())));
}

#[test]
fn a_rule_or_account_without_the_policy_installed_is_refused() {
    let s = setup();
    let signed = vec![&s.env, s.officer.clone()];
    let mut other_rule = s.rule.clone();
    other_rule.id = 2;
    let result = s
        .policy
        .try_enforce(&call(&s, "enroll"), &signed, &other_rule, &s.account);
    assert_eq!(result, Err(Ok(Error::NotInstalled.into())));
    let stranger = Address::generate(&s.env);
    let result = s
        .policy
        .try_enforce(&call(&s, "enroll"), &signed, &s.rule, &stranger);
    assert_eq!(result, Err(Ok(Error::NotInstalled.into())));

    s.policy.uninstall(&s.rule, &s.account);
    let result = s
        .policy
        .try_enforce(&call(&s, "enroll"), &signed, &s.rule, &s.account);
    assert_eq!(result, Err(Ok(Error::NotInstalled.into())));
}

#[test]
fn contract_creation_and_empty_lists_are_refused() {
    let s = setup();
    let signed = vec![&s.env, s.officer.clone()];
    let create = Context::CreateContractHostFn(CreateContractHostFnContext {
        executable: soroban_sdk::auth::ContractExecutable::Wasm(BytesN::<32>::random(&s.env)),
        salt: BytesN::<32>::random(&s.env),
    });
    let result = s.policy.try_enforce(&create, &signed, &s.rule, &s.account);
    assert_eq!(result, Err(Ok(Error::NotAContractCall.into())));

    let empty = AllowlistParams {
        functions: Vec::new(&s.env),
    };
    let result = s.policy.try_install(&empty, &s.rule, &s.account);
    assert_eq!(result, Err(Ok(Error::EmptyAllowlist.into())));
}

#[test]
fn only_the_account_installs_and_enforces() {
    let env = Env::default();
    let policy = FunctionAllowlistClient::new(&env, &env.register(FunctionAllowlist, ()));
    let account = Address::generate(&env);
    let rule = ContextRule {
        id: 0,
        context_type: ContextRuleType::Default,
        name: String::from_str(&env, "default"),
        signers: Vec::new(&env),
        signer_ids: Vec::new(&env),
        policies: Vec::new(&env),
        policy_ids: Vec::new(&env),
        valid_until: None,
    };
    let params = AllowlistParams {
        functions: vec![&env, Symbol::new(&env, "enroll")],
    };
    // No authorization from the account: the install is refused.
    assert!(policy.try_install(&params, &rule, &account).is_err());
}
