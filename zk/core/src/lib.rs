//! The batch statement, shared by the zkVM guest (which proves it), the host
//! (which feeds it) and, mirrored, by the `care_batch` contract and the app.
//!
//! A batch shows that each of its visits is a WebAuthn assertion made by a
//! card enrolled in the program's card tree, over a challenge that binds the
//! batch contract, the kader, the UTC day, that day's beacon and a nonce. The
//! journal reveals the batch contract, the kader, the card tree root, the RP ID
//! hash, the day, the beacon and one nullifier per visit. It does not reveal
//! the cards, their keys, the nonces or the signatures.
#![no_std]
extern crate alloc;

use alloc::vec::Vec;
use p256::ecdsa::{signature::Verifier, Signature, VerifyingKey};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

pub const CHALLENGE_TAG: &[u8] = b"proof-of-care/batch-visit/v1";
pub const NULLIFIER_TAG: &[u8] = b"proof-of-care/batch-nullifier/v1";
pub const JOURNAL_TAG: &[u8] = b"proof-of-care/batch-journal/v1";
/// Visits per batch. The contract has the same bound.
pub const MAX_VISITS: usize = 16;
/// Depth bound of the card tree (up to 2^20 cards).
pub const MAX_DEPTH: usize = 20;

/// `clientDataJSON` must start with these bytes, the base64url challenge and a
/// closing quote, as `care_program` requires for a visit.
const CLIENT_DATA_PREFIX: &[u8] = br#"{"type":"webauthn.get","challenge":""#;
const FLAG_USER_PRESENT: u8 = 0x01;

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Visit {
    pub nonce: [u8; 16],
    /// SEC1 uncompressed P-256 public key (65 bytes).
    pub pubkey: Vec<u8>,
    /// The card's secret salt from enrollment. Kept off-chain by the program;
    /// it hides the key in the tree and keys the nullifier.
    pub salt: [u8; 32],
    pub auth_data: Vec<u8>,
    pub client_data_json: Vec<u8>,
    /// Compact r || s, low-S (64 bytes).
    pub signature: Vec<u8>,
    pub leaf_index: u32,
    /// Siblings from the leaf up.
    pub path: Vec<[u8; 32]>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Batch {
    /// The batch contract's address, as `ScVal` XDR (the contract encodes it
    /// the same way with `to_xdr`).
    pub contract: Vec<u8>,
    /// The kader's address, as `ScVal` XDR.
    pub kader: Vec<u8>,
    pub rp_id_hash: [u8; 32],
    pub card_root: [u8; 32],
    /// UTC day number: ledger timestamp / 86400.
    pub day: u64,
    pub beacon: [u8; 32],
    pub visits: Vec<Visit>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Failure {
    Empty,
    TooManyVisits,
    BadRpId(usize),
    UserNotPresent(usize),
    BadClientData(usize),
    BadPublicKey(usize),
    BadSignature(usize),
    NotInTree(usize),
    DuplicateCard(usize),
}

pub fn sha256(parts: &[&[u8]]) -> [u8; 32] {
    let mut h = Sha256::new();
    for p in parts {
        h.update(p);
    }
    h.finalize().into()
}

fn put(out: &mut Vec<u8>, bytes: &[u8]) {
    out.extend_from_slice(&(bytes.len() as u32).to_be_bytes());
    out.extend_from_slice(bytes);
}

/// What a card signs for a visit in a batch.
pub fn challenge(
    contract: &[u8],
    kader: &[u8],
    day: u64,
    beacon: &[u8; 32],
    nonce: &[u8; 16],
) -> [u8; 32] {
    let mut msg = Vec::new();
    msg.extend_from_slice(CHALLENGE_TAG);
    put(&mut msg, contract);
    put(&mut msg, kader);
    msg.extend_from_slice(&day.to_be_bytes());
    msg.extend_from_slice(beacon);
    msg.extend_from_slice(nonce);
    sha256(&[&msg])
}

pub fn leaf(pubkey: &[u8], salt: &[u8; 32]) -> [u8; 32] {
    sha256(&[&[0u8], pubkey, salt])
}

pub fn node(left: &[u8; 32], right: &[u8; 32]) -> [u8; 32] {
    sha256(&[&[1u8], left, right])
}

/// The root reached from a leaf and its path.
pub fn root_from_path(leaf: [u8; 32], index: u32, path: &[[u8; 32]]) -> [u8; 32] {
    let mut acc = leaf;
    let mut i = index;
    for sibling in path {
        acc = if i & 1 == 0 {
            node(&acc, sibling)
        } else {
            node(sibling, &acc)
        };
        i >>= 1;
    }
    acc
}

/// One per card, batch contract and day: a card pays at most one visit a day.
/// Without the card's salt nobody can link two nullifiers to each other or to
/// a key.
pub fn nullifier(contract: &[u8], salt: &[u8; 32], day: u64) -> [u8; 32] {
    let mut msg = Vec::new();
    msg.extend_from_slice(NULLIFIER_TAG);
    put(&mut msg, contract);
    msg.extend_from_slice(salt);
    msg.extend_from_slice(&day.to_be_bytes());
    sha256(&[&msg])
}

/// The journal the guest commits and the contract rebuilds from its arguments.
pub fn journal(batch: &Batch, nullifiers: &[[u8; 32]]) -> Vec<u8> {
    let mut out = Vec::new();
    out.extend_from_slice(JOURNAL_TAG);
    put(&mut out, &batch.contract);
    put(&mut out, &batch.kader);
    out.extend_from_slice(&batch.card_root);
    out.extend_from_slice(&batch.rp_id_hash);
    out.extend_from_slice(&batch.day.to_be_bytes());
    out.extend_from_slice(&batch.beacon);
    out.extend_from_slice(&(nullifiers.len() as u32).to_be_bytes());
    for n in nullifiers {
        out.extend_from_slice(n);
    }
    out
}

/// base64url without padding, as WebAuthn encodes the challenge.
pub fn base64url(bytes: &[u8]) -> Vec<u8> {
    const ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let mut out = Vec::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let b = [
            chunk[0],
            *chunk.get(1).unwrap_or(&0),
            *chunk.get(2).unwrap_or(&0),
        ];
        let n = (u32::from(b[0]) << 16) | (u32::from(b[1]) << 8) | u32::from(b[2]);
        for i in 0..=chunk.len() {
            out.push(ALPHABET[((n >> (18 - 6 * i)) & 63) as usize]);
        }
    }
    out
}

fn client_data_matches(client_data_json: &[u8], challenge: &[u8; 32]) -> bool {
    let encoded = base64url(challenge);
    let head = CLIENT_DATA_PREFIX.len() + encoded.len() + 1;
    client_data_json.len() >= head
        && client_data_json.starts_with(CLIENT_DATA_PREFIX)
        && client_data_json[CLIENT_DATA_PREFIX.len()..head - 1] == encoded[..]
        && client_data_json[head - 1] == b'"'
}

/// Checks every visit of the batch and returns its journal. The guest commits
/// the journal only if this succeeds.
pub fn check_batch(batch: &Batch) -> Result<Vec<u8>, Failure> {
    if batch.visits.is_empty() {
        return Err(Failure::Empty);
    }
    if batch.visits.len() > MAX_VISITS {
        return Err(Failure::TooManyVisits);
    }
    let mut nullifiers: Vec<[u8; 32]> = Vec::with_capacity(batch.visits.len());
    for (i, v) in batch.visits.iter().enumerate() {
        // The assertion was made for this relying party, with the card touched.
        if v.auth_data.len() < 37 || v.auth_data[..32] != batch.rp_id_hash {
            return Err(Failure::BadRpId(i));
        }
        if v.auth_data[32] & FLAG_USER_PRESENT == 0 {
            return Err(Failure::UserNotPresent(i));
        }
        // A webauthn.get over this visit's challenge.
        let c = challenge(
            &batch.contract,
            &batch.kader,
            batch.day,
            &batch.beacon,
            &v.nonce,
        );
        if !client_data_matches(&v.client_data_json, &c) {
            return Err(Failure::BadClientData(i));
        }
        // ECDSA P-256 over authData || sha256(clientDataJSON), low-S as on Soroban.
        let key = VerifyingKey::from_sec1_bytes(&v.pubkey).map_err(|_| Failure::BadPublicKey(i))?;
        if v.pubkey.len() != 65 {
            return Err(Failure::BadPublicKey(i));
        }
        let sig = Signature::from_slice(&v.signature).map_err(|_| Failure::BadSignature(i))?;
        if sig.normalize_s().is_some() {
            return Err(Failure::BadSignature(i));
        }
        let mut signed = v.auth_data.clone();
        signed.extend_from_slice(&sha256(&[&v.client_data_json]));
        key.verify(&signed, &sig)
            .map_err(|_| Failure::BadSignature(i))?;
        // The card is enrolled: its leaf is in the tree.
        if v.path.len() > MAX_DEPTH
            || root_from_path(leaf(&v.pubkey, &v.salt), v.leaf_index, &v.path) != batch.card_root
        {
            return Err(Failure::NotInTree(i));
        }
        // One visit per card in a batch; the contract enforces it across batches.
        let n = nullifier(&batch.contract, &v.salt, batch.day);
        if nullifiers.contains(&n) {
            return Err(Failure::DuplicateCard(i));
        }
        nullifiers.push(n);
    }
    Ok(journal(batch, &nullifiers))
}

/// Empty leaves pad the tree to a power of two.
pub const EMPTY_LEAF: [u8; 32] = [0u8; 32];

/// All levels of the card tree, leaves first, root last.
pub fn tree(leaves: &[[u8; 32]]) -> Vec<Vec<[u8; 32]>> {
    let mut level: Vec<[u8; 32]> = leaves.to_vec();
    let size = level.len().max(1).next_power_of_two();
    level.resize(size, EMPTY_LEAF);
    let mut levels = alloc::vec![level];
    while levels.last().map_or(0, Vec::len) > 1 {
        let prev = levels.last().unwrap();
        let next = prev.chunks(2).map(|p| node(&p[0], &p[1])).collect();
        levels.push(next);
    }
    levels
}

/// The siblings of leaf `index`, from the bottom up.
pub fn path(levels: &[Vec<[u8; 32]>], index: usize) -> Vec<[u8; 32]> {
    let mut i = index;
    let mut out = Vec::new();
    for level in &levels[..levels.len() - 1] {
        out.push(level[i ^ 1]);
        i >>= 1;
    }
    out
}

#[cfg(test)]
mod test;
