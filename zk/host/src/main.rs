//! zk-prove: proves a batch of visits with the RISC Zero zkVM and compresses
//! the proof to Groth16, the form Stellar's verifier contract checks.
//!
//!   zk-prove image-id
//!   zk-prove prove <batch.json> <proof.json>
//!
//! Proving has two stages: a succinct STARK proof, saved as
//! <proof.json>.succinct so that a rerun can pick it up, then its Groth16
//! wrapping, which runs RISC Zero's prover image in Docker.
//!
//! batch.json holds the batch in hex (see `BatchJson`). proof.json receives the
//! image ID, the journal, its SHA-256 and the seal: the 4-byte verifier
//! selector followed by the Groth16 proof, as risc0-ethereum's `encode_seal`
//! lays it out and the Stellar verifier reads it.
use std::time::Instant;

use methods::{BATCH_ELF, BATCH_ID};
use proof_of_care_zk_core::{Batch, Visit};
use risc0_zkvm::{default_prover, sha::Digest, ExecutorEnv, ProverOpts, Receipt};
use serde::{Deserialize, Serialize};

/// The first four bytes of a seal: a hash of the verifier's parameters. This
/// is the value RISC Zero published for 3.2.0, whose circuits fix the forgeable
/// proofs of every earlier version (GHSA-2hwm-f3w3-mqh4).
const SELECTOR_3_2_0: [u8; 4] = [0x2f, 0x34, 0xb7, 0x62];

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct VisitJson {
    nonce: String,
    pubkey: String,
    salt: String,
    auth_data: String,
    client_data_json: String,
    signature: String,
    leaf_index: u32,
    path: Vec<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct BatchJson {
    contract: String,
    kader: String,
    rp_id_hash: String,
    card_root: String,
    day: u64,
    beacon: String,
    visits: Vec<VisitJson>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ProofJson {
    image_id: String,
    journal: String,
    journal_digest: String,
    seal: String,
    /// Absent when the STARK proof came from an earlier run.
    cycles: Option<u64>,
    stark_seconds: Option<f64>,
    groth16_seconds: f64,
    risc0_zkvm: &'static str,
}

fn bytes(s: &str) -> Vec<u8> {
    hex::decode(s).unwrap_or_else(|e| panic!("bad hex {s:?}: {e}"))
}

fn array<const N: usize>(s: &str) -> [u8; N] {
    bytes(s)
        .try_into()
        .unwrap_or_else(|_| panic!("expected {N} bytes: {s}"))
}

/// Cycles per proven segment, as a power of two. Smaller segments need less
/// memory and more time.
fn segment_po2() -> u32 {
    match std::env::var("ZK_SEGMENT_PO2") {
        Ok(v) => v.parse().expect("ZK_SEGMENT_PO2 is a number"),
        Err(_) => 19,
    }
}

fn image_id() -> String {
    hex::encode(Digest::from(BATCH_ID).as_bytes())
}

fn batch(json: BatchJson) -> Batch {
    Batch {
        contract: bytes(&json.contract),
        kader: bytes(&json.kader),
        rp_id_hash: array(&json.rp_id_hash),
        card_root: array(&json.card_root),
        day: json.day,
        beacon: array(&json.beacon),
        visits: json
            .visits
            .into_iter()
            .map(|v| Visit {
                nonce: array(&v.nonce),
                pubkey: bytes(&v.pubkey),
                salt: array(&v.salt),
                auth_data: bytes(&v.auth_data),
                client_data_json: bytes(&v.client_data_json),
                signature: bytes(&v.signature),
                leaf_index: v.leaf_index,
                path: v.path.iter().map(|p| array(p)).collect(),
            })
            .collect(),
    }
}

fn prove(input: &str, output: &str) {
    let batch = batch(
        serde_json::from_str(&std::fs::read_to_string(input).expect("read batch"))
            .expect("parse batch"),
    );
    // Fail fast, outside the zkVM, with the reason.
    let expected = proof_of_care_zk_core::check_batch(&batch)
        .unwrap_or_else(|f| panic!("batch refused: {f:?}"));

    let succinct_path = format!("{output}.succinct");
    let (succinct, cycles, stark_seconds) = match saved(&succinct_path, &expected) {
        Some(receipt) => {
            eprintln!("STARK proof of this batch found in {succinct_path}");
            (receipt, None, None)
        }
        None => {
            let mut env = ExecutorEnv::builder();
            env.write(&batch)
                .expect("write input")
                .segment_limit_po2(segment_po2());
            let env = env.build().expect("executor env");
            let started = Instant::now();
            let info = default_prover()
                .prove_with_opts(env, BATCH_ELF, &ProverOpts::succinct())
                .expect("prove");
            let seconds = started.elapsed().as_secs_f64();
            std::fs::write(&succinct_path, bincode::serialize(&info.receipt).unwrap())
                .expect("save STARK proof");
            eprintln!(
                "STARK proof of {} visit(s): {} cycles in {} segment(s), {seconds:.0} s",
                batch.visits.len(),
                info.stats.total_cycles,
                info.stats.segments,
            );
            (info.receipt, Some(info.stats.total_cycles), Some(seconds))
        }
    };

    let started = Instant::now();
    let receipt = default_prover()
        .compress(&ProverOpts::groth16(), &succinct)
        .expect("wrap in Groth16");
    let groth16_seconds = started.elapsed().as_secs_f64();
    receipt.verify(BATCH_ID).expect("the receipt verifies");
    assert_eq!(
        receipt.journal.bytes, expected,
        "journal differs from the host's check"
    );

    let groth16 = receipt.inner.groth16().expect("a Groth16 receipt");
    let selector = &groth16.verifier_parameters.as_bytes()[..4];
    assert_eq!(
        selector, SELECTOR_3_2_0,
        "proof is for another verifier version"
    );
    let mut seal = selector.to_vec();
    seal.extend_from_slice(&groth16.seal);
    let digest = proof_of_care_zk_core::sha256(&[&receipt.journal.bytes]);
    let out = ProofJson {
        image_id: image_id(),
        journal: hex::encode(&receipt.journal.bytes),
        journal_digest: hex::encode(digest),
        seal: hex::encode(&seal),
        cycles,
        stark_seconds,
        groth16_seconds,
        risc0_zkvm: risc0_zkvm::VERSION,
    };
    std::fs::write(output, serde_json::to_string_pretty(&out).unwrap()).expect("write proof");
    eprintln!(
        "Groth16 proof: {groth16_seconds:.0} s, seal {} bytes",
        seal.len()
    );
}

/// A STARK proof saved by an earlier run, if it is a valid one of this batch.
fn saved(path: &str, journal: &[u8]) -> Option<Receipt> {
    let receipt: Receipt = bincode::deserialize(&std::fs::read(path).ok()?).ok()?;
    (receipt.journal.bytes == journal && receipt.verify(BATCH_ID).is_ok()).then_some(receipt)
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    match args.get(1).map(String::as_str) {
        Some("image-id") => println!("{}", image_id()),
        Some("prove") if args.len() == 4 => prove(&args[2], &args[3]),
        _ => {
            eprintln!("usage: zk-prove image-id | zk-prove prove <batch.json> <proof.json>");
            std::process::exit(2);
        }
    }
}
