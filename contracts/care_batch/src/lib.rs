//! Privacy mode of a `care_program`: pays a kader for a day's visits against
//! one RISC Zero proof, without putting any patient on-chain.
//!
//! The proof shows that each visit is a WebAuthn assertion by a different card
//! enrolled in a card tree whose root the admin published here, over a
//! challenge that binds this contract, the kader, the UTC day, that day's
//! beacon and a nonce (`zk/core` in the repository). What the chain sees is the
//! kader, the day, the tree root and one nullifier per visit.
//!
//! - Funds: this contract holds its own balance. Nobody can withdraw it; it
//!   only leaves as payment for proven visits, to the kader the cards signed for.
//! - Submission: `record_batch` has no authorization. The proof is the
//!   authority, so anyone can submit it and only its kader is paid.
//! - Once a day per card: a nullifier is a hash of the card's secret salt, this
//!   contract and the day. A second visit by the same card on the same day has
//!   the same nullifier, whichever kader or batch it is in.
//! - Shared with the `care_program`: the registered kaders, the daily beacon
//!   and the rupiah tariff converted at the oracle's price, with its price cap.
//! - Not in this mode: the audit lottery with its held share, and the outcome
//!   bonus. Both name a patient. A batch pays the full tariff at once.
#![no_std]

use soroban_sdk::{
    contract, contractclient, contracterror, contractevent, contractimpl, contracttype,
    token::TokenClient, xdr::ToXdr, Address, Bytes, BytesN, Env, Vec,
};

const DAY_IN_LEDGERS: u32 = 17_280;
const DAY_IN_SECONDS: u64 = 86_400;
const INSTANCE_BUMP_THRESHOLD: u32 = 7 * DAY_IN_LEDGERS;
const INSTANCE_BUMP_TO: u32 = 30 * DAY_IN_LEDGERS;
const ROOT_BUMP_THRESHOLD: u32 = 30 * DAY_IN_LEDGERS;
const ROOT_BUMP_TO: u32 = 120 * DAY_IN_LEDGERS;
/// A nullifier only matters on its own day: a batch for another day is refused.
const NULLIFIER_TTL: u32 = 2 * DAY_IN_LEDGERS;

/// Visits per batch. The guest has the same bound.
pub const MAX_VISITS: u32 = 16;

const JOURNAL_TAG: &[u8] = b"proof-of-care/batch-journal/v1";

/// The parts of `care_program` this contract reads.
#[allow(dead_code)]
#[contractclient(name = "ProgramClient")]
pub trait Program {
    fn is_kader(env: Env, kader: Address) -> bool;
    fn beacon(env: Env) -> Option<BytesN<32>>;
    fn quote(env: Env) -> i128;
}

/// A RISC Zero verifier for Stellar, such as Nethermind's Groth16 verifier. It
/// fails unless `seal` proves that the guest `image_id` ran and committed a
/// journal whose SHA-256 is `journal`.
#[allow(dead_code)]
#[contractclient(name = "VerifierClient")]
pub trait Verifier {
    fn verify(env: Env, seal: Bytes, image_id: BytesN<32>, journal: BytesN<32>);
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Config {
    /// Publishes and revokes card tree roots. Has no access to funds.
    pub admin: Address,
    /// The `care_program` whose kaders, beacon and tariff apply.
    pub program: Address,
    pub token: Address,
    pub verifier: Address,
    /// The guest program a proof must come from.
    pub image_id: BytesN<32>,
    pub rp_id_hash: BytesN<32>,
}

#[contracttype]
#[derive(Clone)]
enum DataKey {
    Config,
    Root(BytesN<32>),
    Nullifier(BytesN<32>),
}

#[contracterror]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Error {
    /// The batch has no visits.
    EmptyBatch = 1,
    /// The batch has more than `MAX_VISITS` visits.
    TooManyVisits = 2,
    /// The kader is not registered in the program.
    KaderNotRegistered = 3,
    /// The card tree root was never published here, or was revoked.
    UnknownRoot = 4,
    /// The program has no beacon for today.
    NoBeacon = 5,
    /// A card in this batch was already paid for a visit today, or is in the
    /// batch twice.
    NullifierUsed = 6,
    /// The proof is not a proof of this batch: this contract, kader, root, RP
    /// ID, today's day and beacon, and these nullifiers.
    InvalidProof = 7,
    /// The program could not price the visit (stale, missing or out of bounds).
    PriceUnavailable = 8,
    /// This contract holds less than the batch is worth.
    InsufficientFunds = 9,
    /// The token transfer failed, for example the kader has no trustline.
    TransferFailed = 10,
}

/// Returned by `record_batch`.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PaidBatch {
    pub day: u64,
    pub visits: u32,
    pub amount: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct BatchPaid {
    #[topic]
    pub kader: Address,
    pub day: u64,
    pub visits: u32,
    pub amount: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CardRootAdded {
    #[topic]
    pub root: BytesN<32>,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CardRootRevoked {
    #[topic]
    pub root: BytesN<32>,
}

#[contract]
pub struct CareBatch;

#[contractimpl]
impl CareBatch {
    pub fn __constructor(env: Env, config: Config) {
        env.storage().instance().set(&DataKey::Config, &config);
        bump_instance(&env);
    }

    /// Admin only. Publishes the root of a tree of enrolled cards. The leaves
    /// stay with the program.
    pub fn add_root(env: Env, root: BytesN<32>) {
        load_config(&env).admin.require_auth();
        let key = DataKey::Root(root.clone());
        env.storage().persistent().set(&key, &true);
        bump_root(&env, &key);
        bump_instance(&env);
        CardRootAdded { root }.publish(&env);
    }

    /// Admin only. Batches proven against this root are refused from now on.
    /// Publish the new root first when a card is added or removed.
    pub fn revoke_root(env: Env, root: BytesN<32>) {
        load_config(&env).admin.require_auth();
        env.storage()
            .persistent()
            .remove(&DataKey::Root(root.clone()));
        CardRootRevoked { root }.publish(&env);
    }

    /// Pays `kader` the program's tariff for each nullifier, if `seal` proves
    /// the batch. Anyone can call it, on the day the visits were made (UTC).
    ///
    /// Checks, in order: size, kader, root, beacon, nullifiers, proof, price,
    /// funds.
    pub fn record_batch(
        env: Env,
        kader: Address,
        card_root: BytesN<32>,
        nullifiers: Vec<BytesN<32>>,
        seal: Bytes,
    ) -> Result<PaidBatch, Error> {
        let config = load_config(&env);
        bump_instance(&env);

        // 1. Size.
        let visits = nullifiers.len();
        if visits == 0 {
            return Err(Error::EmptyBatch);
        }
        if visits > MAX_VISITS {
            return Err(Error::TooManyVisits);
        }

        // 2. The kader is registered in the program.
        let program = ProgramClient::new(&env, &config.program);
        if !program.is_kader(&kader) {
            return Err(Error::KaderNotRegistered);
        }

        // 3. The cards were enrolled by the admin.
        let root_key = DataKey::Root(card_root.clone());
        if !env.storage().persistent().has(&root_key) {
            return Err(Error::UnknownRoot);
        }
        bump_root(&env, &root_key);

        // 4. Today's beacon: no card can have signed before today began.
        let day = env.ledger().timestamp() / DAY_IN_SECONDS;
        let beacon = program.beacon().ok_or(Error::NoBeacon)?;

        // 5. No card is paid twice in a day. Marking each one as it is checked
        // also refuses a nullifier listed twice; an error undoes the marks.
        let temporary = env.storage().temporary();
        for nullifier in nullifiers.iter() {
            let key = DataKey::Nullifier(nullifier);
            if temporary.has(&key) {
                return Err(Error::NullifierUsed);
            }
            temporary.set(&key, &true);
            temporary.extend_ttl(&key, NULLIFIER_TTL, NULLIFIER_TTL);
        }

        // 6. The proof is of exactly this batch.
        let journal = journal(
            &env,
            &env.current_contract_address().to_xdr(&env),
            &kader.clone().to_xdr(&env),
            &card_root,
            &config.rp_id_hash,
            day,
            &beacon,
            &nullifiers,
        );
        let digest: BytesN<32> = env.crypto().sha256(&journal).into();
        let verified = VerifierClient::new(&env, &config.verifier).try_verify(
            &seal,
            &config.image_id,
            &digest,
        );
        if !matches!(verified, Ok(Ok(()))) {
            return Err(Error::InvalidProof);
        }

        // 7. The program's rupiah tariff at today's rate, under its price cap.
        let Ok(Ok(each)) = program.try_quote() else {
            return Err(Error::PriceUnavailable);
        };
        if each <= 0 {
            return Err(Error::PriceUnavailable);
        }
        let amount = each
            .checked_mul(i128::from(visits))
            .ok_or(Error::PriceUnavailable)?;

        // 8. Pay the kader.
        let token = TokenClient::new(&env, &config.token);
        let this = env.current_contract_address();
        if token.balance(&this) < amount {
            return Err(Error::InsufficientFunds);
        }
        if !matches!(token.try_transfer(&this, &kader, &amount), Ok(Ok(()))) {
            return Err(Error::TransferFailed);
        }
        BatchPaid {
            kader,
            day,
            visits,
            amount,
        }
        .publish(&env);
        Ok(PaidBatch {
            day,
            visits,
            amount,
        })
    }

    pub fn config(env: Env) -> Config {
        load_config(&env)
    }

    pub fn is_root(env: Env, root: BytesN<32>) -> bool {
        env.storage().persistent().has(&DataKey::Root(root))
    }

    /// Whether a nullifier was paid. Entries expire after their day has passed.
    pub fn is_spent(env: Env, nullifier: BytesN<32>) -> bool {
        env.storage()
            .temporary()
            .has(&DataKey::Nullifier(nullifier))
    }
}

/// The journal the guest commits, rebuilt from the call and this contract's
/// own state. Must match `journal` in `zk/core`.
#[allow(clippy::too_many_arguments)]
fn journal(
    env: &Env,
    contract: &Bytes,
    kader: &Bytes,
    card_root: &BytesN<32>,
    rp_id_hash: &BytesN<32>,
    day: u64,
    beacon: &BytesN<32>,
    nullifiers: &Vec<BytesN<32>>,
) -> Bytes {
    let mut out = Bytes::from_slice(env, JOURNAL_TAG);
    for address in [contract, kader] {
        out.extend_from_array(&address.len().to_be_bytes());
        out.append(address);
    }
    out.append(&card_root.into());
    out.append(&rp_id_hash.into());
    out.extend_from_array(&day.to_be_bytes());
    out.append(&beacon.into());
    out.extend_from_array(&nullifiers.len().to_be_bytes());
    for nullifier in nullifiers.iter() {
        out.append(&nullifier.into());
    }
    out
}

fn load_config(env: &Env) -> Config {
    // Always present: the constructor writes it atomically at deploy time.
    env.storage().instance().get(&DataKey::Config).unwrap()
}

fn bump_instance(env: &Env) {
    env.storage()
        .instance()
        .extend_ttl(INSTANCE_BUMP_THRESHOLD, INSTANCE_BUMP_TO);
}

fn bump_root(env: &Env, key: &DataKey) {
    env.storage()
        .persistent()
        .extend_ttl(key, ROOT_BUMP_THRESHOLD, ROOT_BUMP_TO);
}

#[cfg(test)]
mod test;
