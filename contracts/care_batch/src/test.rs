extern crate std;

use soroban_sdk::{
    contract, contracterror, contractimpl,
    testutils::{Address as _, Events as _, Ledger as _, MockAuth, MockAuthInvoke},
    token::{StellarAssetClient, TokenClient},
    xdr::ToXdr,
    Address, Bytes, BytesN, Env, Event as _, IntoVal, Vec,
};
use std::string::String;

use crate::{journal, BatchPaid, CareBatch, CareBatchClient, Config, Error, PaidBatch, MAX_VISITS};

const DAY: u64 = 20_444;
const QUOTE: i128 = 27_144_408;
const FUNDS: i128 = 1_000_000_000;

#[contracterror]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[repr(u32)]
enum MockError {
    Refused = 1,
}

/// Stands in for the RISC Zero verifier: a "proof" is the SHA-256 of the image
/// ID and the journal digest. It only shows that `care_batch` asks about the
/// right image and journal. The real verifier and real proofs run in `make zk`.
#[contract]
struct MockVerifier;

#[contractimpl]
impl MockVerifier {
    pub fn verify(
        env: Env,
        seal: Bytes,
        image_id: BytesN<32>,
        journal: BytesN<32>,
    ) -> Result<(), MockError> {
        if seal == mock_seal(&env, &image_id, &journal) {
            Ok(())
        } else {
            Err(MockError::Refused)
        }
    }
}

fn mock_seal(env: &Env, image_id: &BytesN<32>, journal: &BytesN<32>) -> Bytes {
    let mut data: Bytes = image_id.into();
    data.append(&journal.into());
    BytesN::from(env.crypto().sha256(&data)).into()
}

/// Stands in for the `care_program`.
#[contract]
struct MockProgram;

#[contractimpl]
impl MockProgram {
    pub fn set_kader(env: Env, kader: Address) {
        env.storage().instance().set(&kader, &true);
    }
    pub fn set_beacon(env: Env, day: u64, beacon: BytesN<32>) {
        env.storage().instance().set(&day, &beacon);
    }
    pub fn set_quote(env: Env, quote: i128) {
        env.storage().instance().set(&0u32, &quote);
    }
    pub fn is_kader(env: Env, kader: Address) -> bool {
        env.storage().instance().has(&kader)
    }
    pub fn beacon(env: Env) -> Option<BytesN<32>> {
        let day = env.ledger().timestamp() / 86_400;
        env.storage().instance().get(&day)
    }
    pub fn quote(env: Env) -> Result<i128, MockError> {
        env.storage()
            .instance()
            .get(&0u32)
            .ok_or(MockError::Refused)
    }
}

struct Setup {
    env: Env,
    batch: CareBatchClient<'static>,
    program: MockProgramClient<'static>,
    token: Address,
    admin: Address,
    kader: Address,
    root: BytesN<32>,
}

fn b32(env: &Env, v: u8) -> BytesN<32> {
    BytesN::from_array(env, &[v; 32])
}

fn setup() -> Setup {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_timestamp(DAY * 86_400 + 3_600);
    let token = env
        .register_stellar_asset_contract_v2(Address::generate(&env))
        .address();
    let program = MockProgramClient::new(&env, &env.register(MockProgram, ()));
    let admin = Address::generate(&env);
    let config = Config {
        admin: admin.clone(),
        program: program.address.clone(),
        token: token.clone(),
        verifier: env.register(MockVerifier, ()),
        image_id: b32(&env, 0x1d),
        rp_id_hash: b32(&env, 0x49),
    };
    let batch = CareBatchClient::new(&env, &env.register(CareBatch, (config,)));
    let kader = Address::generate(&env);
    program.set_kader(&kader);
    program.set_beacon(&DAY, &b32(&env, 5));
    program.set_quote(&QUOTE);
    StellarAssetClient::new(&env, &token).mint(&batch.address, &FUNDS);
    let root = b32(&env, 0x60);
    batch.add_root(&root);
    Setup {
        env,
        batch,
        program,
        token,
        admin,
        kader,
        root,
    }
}

impl Setup {
    fn nullifiers(&self, values: &[u8]) -> Vec<BytesN<32>> {
        let mut out = Vec::new(&self.env);
        for v in values {
            out.push_back(b32(&self.env, *v));
        }
        out
    }

    /// The stand-in proof of a batch made on `day` with `beacon`.
    fn seal_for(
        &self,
        kader: &Address,
        root: &BytesN<32>,
        day: u64,
        beacon: u8,
        nullifiers: &Vec<BytesN<32>>,
    ) -> Bytes {
        let config = self.batch.config();
        let journal = journal(
            &self.env,
            &self.batch.address.clone().to_xdr(&self.env),
            &kader.clone().to_xdr(&self.env),
            root,
            &config.rp_id_hash,
            day,
            &b32(&self.env, beacon),
            nullifiers,
        );
        let digest = self.env.crypto().sha256(&journal).into();
        mock_seal(&self.env, &config.image_id, &digest)
    }

    fn seal(&self, nullifiers: &Vec<BytesN<32>>) -> Bytes {
        self.seal_for(&self.kader, &self.root, DAY, 5, nullifiers)
    }

    fn submit(&self, nullifiers: &Vec<BytesN<32>>, seal: &Bytes) -> Result<PaidBatch, Error> {
        match self
            .batch
            .try_record_batch(&self.kader, &self.root, nullifiers, seal)
        {
            Ok(paid) => Ok(paid.unwrap()),
            Err(e) => Err(e.unwrap()),
        }
    }

    fn balance(&self, who: &Address) -> i128 {
        TokenClient::new(&self.env, &self.token).balance(who)
    }
}

#[test]
fn a_proven_batch_pays_the_kader_for_each_visit() {
    let s = setup();
    let n = s.nullifiers(&[1, 2, 3]);
    // Anyone submits: the call needs no authorization at all.
    s.env.set_auths(&[]);
    let paid = s.batch.record_batch(&s.kader, &s.root, &n, &s.seal(&n));
    let event = BatchPaid {
        kader: s.kader.clone(),
        day: DAY,
        visits: 3,
        amount: 3 * QUOTE,
    };
    let events = s.env.events().all().filter_by_contract(&s.batch.address);
    assert_eq!(events, [event.to_xdr(&s.env, &s.batch.address)]);
    assert_eq!(
        paid,
        PaidBatch {
            day: DAY,
            visits: 3,
            amount: 3 * QUOTE
        }
    );
    assert_eq!(s.balance(&s.kader), 3 * QUOTE);
    assert_eq!(s.balance(&s.batch.address), FUNDS - 3 * QUOTE);
    assert!(n.iter().all(|x| s.batch.is_spent(&x)));
}

#[test]
fn a_card_is_paid_once_a_day() {
    let s = setup();
    let n = s.nullifiers(&[1, 2]);
    let seal = s.seal(&n);
    s.submit(&n, &seal).unwrap();
    assert_eq!(s.submit(&n, &seal), Err(Error::NullifierUsed));
    // One paid card among new ones refuses the batch, and pays none of it.
    let mixed = s.nullifiers(&[3, 2]);
    assert_eq!(s.submit(&mixed, &s.seal(&mixed)), Err(Error::NullifierUsed));
    assert!(!s.batch.is_spent(&b32(&s.env, 3)));
    // The same card twice in one batch.
    let twice = s.nullifiers(&[4, 4]);
    assert_eq!(s.submit(&twice, &s.seal(&twice)), Err(Error::NullifierUsed));
    // Another kader cannot be paid for the same card either.
    let other = Address::generate(&s.env);
    s.program.set_kader(&other);
    let one = s.nullifiers(&[1]);
    let seal = s.seal_for(&other, &s.root, DAY, 5, &one);
    assert_eq!(
        s.batch.try_record_batch(&other, &s.root, &one, &seal),
        Err(Ok(Error::NullifierUsed))
    );
    assert_eq!(s.balance(&s.kader), 2 * QUOTE);
}

#[test]
fn a_proof_of_another_batch_is_refused() {
    let s = setup();
    let n = s.nullifiers(&[1, 2]);
    let seal = s.seal(&n);
    // Another registered kader submits the kader's proof as their own.
    let thief = Address::generate(&s.env);
    s.program.set_kader(&thief);
    assert_eq!(
        s.batch.try_record_batch(&thief, &s.root, &n, &seal),
        Err(Ok(Error::InvalidProof))
    );
    // Another published root, an added visit, a swapped nullifier, a bad seal.
    let root = b32(&s.env, 0x61);
    s.batch.add_root(&root);
    assert_eq!(
        s.batch.try_record_batch(&s.kader, &root, &n, &seal),
        Err(Ok(Error::InvalidProof))
    );
    for values in [&[1u8, 2, 3][..], &[1, 9], &[2, 1], &[1]] {
        assert_eq!(
            s.submit(&s.nullifiers(values), &seal),
            Err(Error::InvalidProof)
        );
    }
    assert_eq!(s.submit(&n, &Bytes::new(&s.env)), Err(Error::InvalidProof));
    // Nothing was consumed: the honest submission still pays.
    s.submit(&n, &seal).unwrap();
    assert_eq!(s.balance(&thief), 0);
}

#[test]
fn a_batch_only_pays_on_its_own_day() {
    let s = setup();
    let n = s.nullifiers(&[1]);
    let seal = s.seal(&n);
    s.env.ledger().set_timestamp((DAY + 1) * 86_400);
    assert_eq!(s.submit(&n, &seal), Err(Error::NoBeacon));
    s.program.set_beacon(&(DAY + 1), &b32(&s.env, 6));
    assert_eq!(s.submit(&n, &seal), Err(Error::InvalidProof));
    // Same day number, other beacon.
    let guessed = s.seal_for(&s.kader, &s.root, DAY + 1, 5, &n);
    assert_eq!(s.submit(&n, &guessed), Err(Error::InvalidProof));
}

#[test]
fn only_published_roots_count_and_a_revoked_one_stops() {
    let s = setup();
    let n = s.nullifiers(&[1]);
    let unknown = b32(&s.env, 0x77);
    let seal = s.seal_for(&s.kader, &unknown, DAY, 5, &n);
    assert_eq!(
        s.batch.try_record_batch(&s.kader, &unknown, &n, &seal),
        Err(Ok(Error::UnknownRoot))
    );
    s.batch.revoke_root(&s.root);
    assert!(!s.batch.is_root(&s.root));
    assert_eq!(s.submit(&n, &s.seal(&n)), Err(Error::UnknownRoot));
}

#[test]
fn only_the_admin_publishes_and_revokes_roots() {
    let s = setup();
    let root = b32(&s.env, 0x62);
    let stranger = Address::generate(&s.env);
    for (signer, allowed) in [(&stranger, false), (&s.admin, true)] {
        for name in ["add_root", "revoke_root"] {
            let invoke = MockAuthInvoke {
                contract: &s.batch.address,
                fn_name: name,
                args: (root.clone(),).into_val(&s.env),
                sub_invokes: &[],
            };
            s.env.mock_auths(&[MockAuth {
                address: signer,
                invoke: &invoke,
            }]);
            let ok = match name {
                "add_root" => s.batch.try_add_root(&root).is_ok(),
                _ => s.batch.try_revoke_root(&root).is_ok(),
            };
            assert_eq!(ok, allowed, "{name}");
        }
    }
}

#[test]
fn kader_size_price_and_funds_are_checked() {
    let s = setup();
    let n = s.nullifiers(&[1]);
    let stranger = Address::generate(&s.env);
    let seal = s.seal_for(&stranger, &s.root, DAY, 5, &n);
    assert_eq!(
        s.batch.try_record_batch(&stranger, &s.root, &n, &seal),
        Err(Ok(Error::KaderNotRegistered))
    );

    let none = s.nullifiers(&[]);
    assert_eq!(s.submit(&none, &s.seal(&none)), Err(Error::EmptyBatch));
    let values: std::vec::Vec<u8> = (1..=MAX_VISITS as u8 + 1).collect();
    let many = s.nullifiers(&values);
    assert_eq!(s.submit(&many, &s.seal(&many)), Err(Error::TooManyVisits));

    s.program.set_quote(&0);
    assert_eq!(s.submit(&n, &s.seal(&n)), Err(Error::PriceUnavailable));
    s.program.set_quote(&(FUNDS + 1));
    assert_eq!(s.submit(&n, &s.seal(&n)), Err(Error::InsufficientFunds));
    // The nullifier is still unused, so the visit can be paid later.
    s.program.set_quote(&FUNDS);
    s.submit(&n, &s.seal(&n)).unwrap();

    let max = s.nullifiers(&values[1..]);
    s.program.set_quote(&1);
    StellarAssetClient::new(&s.env, &s.token).mint(&s.batch.address, &16);
    assert_eq!(s.submit(&max, &s.seal(&max)).unwrap().visits, MAX_VISITS);
}

/// The same vector as `zk/core/src/test.rs` and `app/src/zk.test.ts`.
#[test]
fn journal_matches_the_guest() {
    let env = Env::default();
    let j = journal(
        &env,
        &Bytes::from_array(&env, &[1, 2, 3]),
        &Bytes::from_array(&env, &[4, 5]),
        &b32(&env, 6),
        &b32(&env, 7),
        20_000,
        &b32(&env, 8),
        &Vec::from_array(&env, [b32(&env, 9), b32(&env, 10)]),
    );
    let hex: String = env
        .crypto()
        .sha256(&j)
        .to_array()
        .iter()
        .map(|b| std::format!("{b:02x}"))
        .collect();
    assert_eq!(
        hex,
        "755c2ed65fbd2f850a7c1beb94aef3b04fad17e4a434dfbb61f5503c4d5b16fc"
    );
}
