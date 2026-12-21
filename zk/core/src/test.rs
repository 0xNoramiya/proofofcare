extern crate std;

use super::*;
use alloc::vec;
use p256::ecdsa::{signature::Signer, SigningKey};
use rand_core::OsRng;
use std::string::String;

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| std::format!("{b:02x}")).collect()
}

const RP_ID_HASH: [u8; 32] = [0x49; 32];

struct Card {
    key: SigningKey,
    salt: [u8; 32],
    counter: u32,
}

impl Card {
    fn new() -> Self {
        let mut salt = [0u8; 32];
        rand_core::RngCore::fill_bytes(&mut OsRng, &mut salt);
        Card {
            key: SigningKey::random(&mut OsRng),
            salt,
            counter: 0,
        }
    }
    fn pubkey(&self) -> Vec<u8> {
        self.key
            .verifying_key()
            .to_encoded_point(false)
            .as_bytes()
            .to_vec()
    }
    fn leaf(&self) -> [u8; 32] {
        leaf(&self.pubkey(), &self.salt)
    }
    /// A software authenticator: authData, clientDataJSON and a low-S signature.
    fn sign(&mut self, challenge: &[u8; 32], flags: u8) -> (Vec<u8>, Vec<u8>, Vec<u8>) {
        self.counter += 1;
        let mut auth_data = RP_ID_HASH.to_vec();
        auth_data.push(flags);
        auth_data.extend_from_slice(&self.counter.to_be_bytes());
        let mut cdj = br#"{"type":"webauthn.get","challenge":""#.to_vec();
        cdj.extend_from_slice(&base64url(challenge));
        cdj.extend_from_slice(br#"","origin":"http://localhost:8787","crossOrigin":false}"#);
        let mut signed = auth_data.clone();
        signed.extend_from_slice(&sha256(&[&cdj]));
        let sig: Signature = self.key.sign(&signed);
        let sig = sig.normalize_s().unwrap_or(sig);
        (auth_data, cdj, sig.to_bytes().to_vec())
    }
}

fn batch_of(cards: &mut [Card], tapping: &[usize]) -> Batch {
    let leaves: Vec<[u8; 32]> = cards.iter().map(Card::leaf).collect();
    let levels = tree(&leaves);
    let mut batch = Batch {
        contract: vec![0, 0, 0, 18, 0, 0, 0, 1, 7, 7],
        kader: vec![0, 0, 0, 18, 0, 0, 0, 0, 9, 9],
        rp_id_hash: RP_ID_HASH,
        card_root: *levels.last().unwrap().first().unwrap(),
        day: 20_444,
        beacon: [5; 32],
        visits: vec![],
    };
    for (n, &i) in tapping.iter().enumerate() {
        let nonce = [n as u8 + 1; 16];
        let c = challenge(
            &batch.contract,
            &batch.kader,
            batch.day,
            &batch.beacon,
            &nonce,
        );
        let (auth_data, client_data_json, signature) = cards[i].sign(&c, 0x01);
        batch.visits.push(Visit {
            nonce,
            pubkey: cards[i].pubkey(),
            salt: cards[i].salt,
            auth_data,
            client_data_json,
            signature,
            leaf_index: i as u32,
            path: path(&levels, i),
        });
    }
    batch
}

fn cards(n: u8) -> Vec<Card> {
    (0..n).map(|_| Card::new()).collect()
}

#[test]
fn a_batch_of_enrolled_cards_yields_its_journal() {
    let mut cs = cards(5);
    let batch = batch_of(&mut cs, &[0, 2, 4]);
    let journal = check_batch(&batch).unwrap();
    let nullifiers: Vec<[u8; 32]> = [0, 2, 4]
        .iter()
        .map(|&i| nullifier(&batch.contract, &cs[i].salt, batch.day))
        .collect();
    assert_eq!(journal, super::journal(&batch, &nullifiers));
    // The journal names no card: no key and no salt appears in it.
    for c in &cs {
        let pk = c.pubkey();
        assert!(!journal.windows(pk.len()).any(|w| w == &pk[..]));
        assert!(!journal.windows(32).any(|w| w == c.salt));
    }
}

#[test]
fn a_visit_signed_for_another_kader_or_day_is_refused() {
    let mut cs = cards(2);
    let mut batch = batch_of(&mut cs, &[0, 1]);
    batch.kader = vec![0, 0, 0, 18, 0, 0, 0, 0, 1, 1];
    assert_eq!(check_batch(&batch), Err(Failure::BadClientData(0)));
    let mut batch = batch_of(&mut cs, &[0, 1]);
    batch.day += 1;
    assert_eq!(check_batch(&batch), Err(Failure::BadClientData(0)));
    let mut batch = batch_of(&mut cs, &[0, 1]);
    batch.beacon = [6; 32];
    assert_eq!(check_batch(&batch), Err(Failure::BadClientData(0)));
}

#[test]
fn rp_id_and_user_presence_are_checked() {
    let mut cs = cards(2);
    let mut batch = batch_of(&mut cs, &[0, 1]);
    batch.rp_id_hash = [0x50; 32];
    assert_eq!(check_batch(&batch), Err(Failure::BadRpId(0)));
    let mut batch = batch_of(&mut cs, &[0, 1]);
    let c = challenge(
        &batch.contract,
        &batch.kader,
        batch.day,
        &batch.beacon,
        &batch.visits[1].nonce,
    );
    let (auth_data, cdj, sig) = cs[1].sign(&c, 0x00);
    batch.visits[1].auth_data = auth_data;
    batch.visits[1].client_data_json = cdj;
    batch.visits[1].signature = sig;
    assert_eq!(check_batch(&batch), Err(Failure::UserNotPresent(1)));
}

#[test]
fn a_signature_by_another_key_or_high_s_is_refused() {
    let mut cs = cards(3);
    let mut batch = batch_of(&mut cs, &[0, 1]);
    batch.visits[1].signature = batch.visits[0].signature.clone();
    assert_eq!(check_batch(&batch), Err(Failure::BadSignature(1)));

    let mut batch = batch_of(&mut cs, &[0]);
    let sig = Signature::from_slice(&batch.visits[0].signature).unwrap();
    let (r, s) = sig.split_scalars();
    let high = Signature::from_scalars(r, -*s).unwrap();
    batch.visits[0].signature = high.to_bytes().to_vec();
    assert_eq!(check_batch(&batch), Err(Failure::BadSignature(0)));
}

#[test]
fn a_card_outside_the_tree_is_refused() {
    let mut cs = cards(4);
    let mut batch = batch_of(&mut cs, &[0, 3]);
    // A real card and a valid signature, but enrolled in another tree.
    let mut others = cards(4);
    let other = batch_of(&mut others, &[1]);
    let mut visit = other.visits[0].clone();
    let c = challenge(
        &batch.contract,
        &batch.kader,
        batch.day,
        &batch.beacon,
        &visit.nonce,
    );
    let (auth_data, cdj, sig) = others[1].sign(&c, 0x01);
    visit.auth_data = auth_data;
    visit.client_data_json = cdj;
    visit.signature = sig;
    batch.visits.push(visit);
    assert_eq!(check_batch(&batch), Err(Failure::NotInTree(2)));
    // The right card with a salt it was not enrolled with.
    let mut batch = batch_of(&mut cs, &[0, 3]);
    batch.visits[1].salt = [0xee; 32];
    assert_eq!(check_batch(&batch), Err(Failure::NotInTree(1)));
}

#[test]
fn one_card_counts_once_per_batch_and_batches_have_bounds() {
    let mut cs = cards(17);
    let batch = batch_of(&mut cs, &[2, 1, 2]);
    assert_eq!(check_batch(&batch), Err(Failure::DuplicateCard(2)));
    let mut empty = batch_of(&mut cs, &[0]);
    empty.visits.clear();
    assert_eq!(check_batch(&empty), Err(Failure::Empty));
    let all: Vec<usize> = (0..17).collect();
    assert_eq!(
        check_batch(&batch_of(&mut cs, &all)),
        Err(Failure::TooManyVisits)
    );
    assert!(check_batch(&batch_of(&mut cs, &all[..16])).is_ok());
}

#[test]
fn base64url_and_tree_paths() {
    assert_eq!(base64url(b""), b"");
    assert_eq!(base64url(b"f"), b"Zg");
    assert_eq!(base64url(b"fo"), b"Zm8");
    assert_eq!(base64url(b"foo"), b"Zm9v");
    assert_eq!(base64url(&[0xfb, 0xff]), b"-_8");
    let leaves: Vec<[u8; 32]> = (0u8..5).map(|i| [i; 32]).collect();
    let levels = tree(&leaves);
    assert_eq!(levels[0].len(), 8);
    let root = levels.last().unwrap()[0];
    for (i, l) in leaves.iter().enumerate() {
        assert_eq!(root_from_path(*l, i as u32, &path(&levels, i)), root);
    }
    assert_ne!(root_from_path(leaves[1], 0, &path(&levels, 1)), root);
}

/// Fixed vectors. `care_batch`'s tests and the app's tests check the same values.
#[test]
fn vectors() {
    let contract = [1u8, 2, 3];
    let kader = [4u8, 5];
    let batch = Batch {
        contract: contract.to_vec(),
        kader: kader.to_vec(),
        rp_id_hash: [7; 32],
        card_root: [6; 32],
        day: 20_000,
        beacon: [8; 32],
        visits: vec![],
    };
    let j = journal(&batch, &[[9; 32], [10; 32]]);
    assert_eq!(
        hex(&sha256(&[&j])),
        "755c2ed65fbd2f850a7c1beb94aef3b04fad17e4a434dfbb61f5503c4d5b16fc"
    );
    assert_eq!(
        hex(&challenge(&contract, &kader, 20_000, &[8; 32], &[11; 16])),
        "f89796e96cccf2f02aafc075ed77ba8126748ade32760c4c31abb8168f86c9e2"
    );
    assert_eq!(
        hex(&nullifier(&contract, &[12; 32], 20_000)),
        "4f198120624577cb9578afc398369de0199158a1a208698972f7ed48cfc8e5a9"
    );
    assert_eq!(
        hex(&leaf(&[4; 65], &[12; 32])),
        "43e66f6d1a0d2c15f9b4688b2784259c02bfa6b631c74dd7b8e61bef721617a8"
    );
}
