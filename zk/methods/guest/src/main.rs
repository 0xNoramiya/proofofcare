//! Proves a kader's batch of visits: every visit is a card tap by an enrolled
//! card over this batch's challenge (see `proof-of-care-zk-core`). Commits the
//! journal, which names no card. Panics, so no proof exists, if any check fails.
use proof_of_care_zk_core::{check_batch, Batch};
use risc0_zkvm::guest::env;

fn main() {
    let batch: Batch = env::read();
    match check_batch(&batch) {
        Ok(journal) => env::commit_slice(&journal),
        Err(failure) => panic!("batch refused: {failure:?}"),
    }
}
