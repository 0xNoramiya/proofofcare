//! Prints the guest's image ID, without building the prover.
fn main() {
    let id: String = methods::BATCH_ID
        .iter()
        .flat_map(|word| word.to_le_bytes())
        .map(|byte| format!("{byte:02x}"))
        .collect();
    println!("{id}");
}
