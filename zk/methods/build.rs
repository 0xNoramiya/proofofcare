//! Builds the guest in RISC Zero's pinned builder image, so that the image ID
//! depends on this source alone and not on the machine that built it.
use std::collections::HashMap;

use risc0_build::{embed_methods_with_options, DockerOptionsBuilder, GuestOptionsBuilder};

fn main() {
    let docker = DockerOptionsBuilder::default()
        .root_dir("..")
        .build()
        .unwrap();
    let guest = GuestOptionsBuilder::default()
        .use_docker(docker)
        .build()
        .unwrap();
    embed_methods_with_options(HashMap::from([("batch", guest)]));
}
