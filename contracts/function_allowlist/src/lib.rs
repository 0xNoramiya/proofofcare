//! A context-rule policy for OpenZeppelin smart accounts (stellar-accounts
//! 0.8.0, the account Smart Account Kit deploys): the rule's signers may call
//! only the listed functions, and every signer of the rule must sign.
//!
//! Proof of Care uses it to give a Puskesmas enrollment desk a key that can
//! call `enroll` and `enroll_account` on one program, and nothing else, for as
//! long as the rule is valid, while the program holder's default rule keeps
//! every other admin power.
//!
//! A rule with policies leaves signer checks to its policies, so this policy
//! checks the signers itself before it checks the function.
#![no_std]

use soroban_sdk::{
    auth::{Context, ContractContext},
    contract, contracterror, contractimpl, contracttype, panic_with_error, Address, Env, Symbol,
    Vec,
};
use stellar_accounts::smart_account::{ContextRule, Signer};

#[cfg(test)]
mod test;

const TTL_THRESHOLD: u32 = 17_280 * 30;
const TTL_EXTEND: u32 = 17_280 * 120;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Error {
    /// The policy is not installed on this rule of this account.
    NotInstalled = 1,
    /// The call is not to one of the listed functions.
    FunctionNotAllowed = 2,
    /// Not every signer of the rule signed.
    MissingSigner = 3,
    /// The rule asked to authorize something other than a contract call.
    NotAContractCall = 4,
    /// The install parameters list no function.
    EmptyAllowlist = 5,
}

/// Install parameters: the functions the rule's signers may call.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AllowlistParams {
    pub functions: Vec<Symbol>,
}

#[contracttype]
enum DataKey {
    Functions(Address, u32),
}

#[contract]
pub struct FunctionAllowlist;

#[contractimpl]
impl FunctionAllowlist {
    /// Called by the account when it attaches this policy to a rule.
    pub fn install(
        e: &Env,
        install_params: AllowlistParams,
        context_rule: ContextRule,
        smart_account: Address,
    ) {
        smart_account.require_auth();
        if install_params.functions.is_empty() {
            panic_with_error!(e, Error::EmptyAllowlist);
        }
        let key = DataKey::Functions(smart_account, context_rule.id);
        e.storage()
            .persistent()
            .set(&key, &install_params.functions);
        e.storage()
            .persistent()
            .extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND);
    }

    /// Called by the account in `__check_auth` for every context the rule
    /// authorizes. Panics unless all rule signers signed and the call is to a
    /// listed function.
    pub fn enforce(
        e: &Env,
        context: Context,
        authenticated_signers: Vec<Signer>,
        context_rule: ContextRule,
        smart_account: Address,
    ) {
        smart_account.require_auth();
        if context_rule.signers.is_empty()
            || context_rule
                .signers
                .iter()
                .any(|s| !authenticated_signers.contains(&s))
        {
            panic_with_error!(e, Error::MissingSigner);
        }
        let fn_name = match context {
            Context::Contract(ContractContext { fn_name, .. }) => fn_name,
            _ => panic_with_error!(e, Error::NotAContractCall),
        };
        let key = DataKey::Functions(smart_account, context_rule.id);
        let functions: Vec<Symbol> = e
            .storage()
            .persistent()
            .get(&key)
            .unwrap_or_else(|| panic_with_error!(e, Error::NotInstalled));
        e.storage()
            .persistent()
            .extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND);
        if !functions.contains(&fn_name) {
            panic_with_error!(e, Error::FunctionNotAllowed);
        }
    }

    /// Called by the account when it removes this policy from a rule.
    pub fn uninstall(e: &Env, context_rule: ContextRule, smart_account: Address) {
        smart_account.require_auth();
        e.storage()
            .persistent()
            .remove(&DataKey::Functions(smart_account, context_rule.id));
    }

    /// The functions a rule of an account may call.
    pub fn functions(e: &Env, smart_account: Address, context_rule_id: u32) -> Vec<Symbol> {
        e.storage()
            .persistent()
            .get(&DataKey::Functions(smart_account, context_rule_id))
            .unwrap_or_else(|| Vec::new(e))
    }
}
