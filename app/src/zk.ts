/**
 * Privacy mode: a kader's visits proven in a batch with RISC Zero. Mirrors
 * `zk/core` (the statement the guest proves) and `contracts/care_batch` (which
 * rebuilds the journal): challenge, card tree, nullifiers and journal must be
 * byte for byte the same in all three. The vectors in zk.test.ts are the same
 * as in the Rust tests.
 */
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import { Address } from "@stellar/stellar-sdk";
import { concatBytes, derToCompactLowS, sha256, toHex, type Assertion } from "./webauthn.ts";

export const CHALLENGE_TAG = "proof-of-care/batch-visit/v1";
export const NULLIFIER_TAG = "proof-of-care/batch-nullifier/v1";
export const JOURNAL_TAG = "proof-of-care/batch-journal/v1";
export const MAX_VISITS = 16;
export const EMPTY_LEAF = new Uint8Array(32);

/** Where `rzup` installs RISC Zero's tools. */
export const RISC0_BIN = join(homedir(), ".risc0", "bin");

const text = (s: string) => new TextEncoder().encode(s);

function u32be(n: number): Uint8Array {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, n, false);
  return out;
}

function u64be(n: bigint): Uint8Array {
  const out = new Uint8Array(8);
  new DataView(out.buffer).setBigUint64(0, n, false);
  return out;
}

function put(bytes: Uint8Array): Uint8Array {
  return concatBytes(u32be(bytes.length), bytes);
}

/** An address as the contract encodes it with `to_xdr`: an `ScVal`. */
export function addressXdr(address: string): Uint8Array {
  return new Uint8Array(new Address(address).toScVal().toXDR());
}

/** What a card signs for a visit in a batch. */
export function batchChallenge(
  contract: Uint8Array,
  kader: Uint8Array,
  day: bigint,
  beacon: Uint8Array,
  nonce: Uint8Array,
): Uint8Array {
  return sha256(concatBytes(text(CHALLENGE_TAG), put(contract), put(kader), u64be(day), beacon, nonce));
}

export function leaf(pubkey: Uint8Array, salt: Uint8Array): Uint8Array {
  return sha256(concatBytes(new Uint8Array([0]), pubkey, salt));
}

export function node(left: Uint8Array, right: Uint8Array): Uint8Array {
  return sha256(concatBytes(new Uint8Array([1]), left, right));
}

function at<T>(items: readonly T[], index: number): T {
  const item = items[index];
  if (item === undefined) throw new Error(`index ${index} is outside the tree`);
  return item;
}

/** All levels of the card tree, leaves first, root last. */
export function tree(leaves: Uint8Array[]): Uint8Array[][] {
  let level = [...leaves];
  while (level.length === 0 || !Number.isInteger(Math.log2(level.length))) level.push(EMPTY_LEAF);
  const levels = [level];
  while (level.length > 1) {
    const below = level;
    level = Array.from({ length: below.length / 2 }, (_, i) => node(at(below, 2 * i), at(below, 2 * i + 1)));
    levels.push(level);
  }
  return levels;
}

export function rootOf(levels: Uint8Array[][]): Uint8Array {
  return at(at(levels, levels.length - 1), 0);
}

/** The siblings of leaf `index`, from the bottom up. */
export function path(levels: Uint8Array[][], index: number): Uint8Array[] {
  return levels.slice(0, -1).map((level, height) => at(level, (index >> height) ^ 1));
}

export function nullifier(contract: Uint8Array, salt: Uint8Array, day: bigint): Uint8Array {
  return sha256(concatBytes(text(NULLIFIER_TAG), put(contract), salt, u64be(day)));
}

export function journal(fields: {
  contract: Uint8Array;
  kader: Uint8Array;
  cardRoot: Uint8Array;
  rpIdHash: Uint8Array;
  day: bigint;
  beacon: Uint8Array;
  nullifiers: Uint8Array[];
}): Uint8Array {
  return concatBytes(
    text(JOURNAL_TAG),
    put(fields.contract),
    put(fields.kader),
    fields.cardRoot,
    fields.rpIdHash,
    u64be(fields.day),
    fields.beacon,
    u32be(fields.nullifiers.length),
    ...fields.nullifiers,
  );
}

/** A card enrolled for privacy mode: its key and the salt the program keeps. */
export interface PrivateCard {
  pubkey: Uint8Array;
  salt: Uint8Array;
}

export function newSalt(): Uint8Array {
  return new Uint8Array(randomBytes(32));
}

export interface TappedVisit {
  card: PrivateCard;
  leafIndex: number;
  nonce: Uint8Array;
  assertion: Assertion;
}

/** The prover's input, in the hex layout `zk-prove` reads. */
export function batchInput(fields: {
  contract: Uint8Array;
  kader: Uint8Array;
  rpIdHash: Uint8Array;
  levels: Uint8Array[][];
  day: bigint;
  beacon: Uint8Array;
  visits: TappedVisit[];
}): object {
  return {
    contract: toHex(fields.contract),
    kader: toHex(fields.kader),
    rpIdHash: toHex(fields.rpIdHash),
    cardRoot: toHex(rootOf(fields.levels)),
    day: Number(fields.day),
    beacon: toHex(fields.beacon),
    visits: fields.visits.map((v) => ({
      nonce: toHex(v.nonce),
      pubkey: toHex(v.card.pubkey),
      salt: toHex(v.card.salt),
      authData: toHex(v.assertion.authenticatorData),
      clientDataJson: toHex(v.assertion.clientDataJSON),
      signature: toHex(derToCompactLowS(v.assertion.signatureDer)),
      leafIndex: v.leafIndex,
      path: path(fields.levels, v.leafIndex).map(toHex),
    })),
  };
}

/** What `zk-prove prove` writes. */
export interface Proof {
  imageId: string;
  journal: string;
  journalDigest: string;
  /** 4-byte verifier selector, then the 256-byte Groth16 proof. */
  seal: string;
  /** Absent when the STARK proof came from an earlier run. */
  cycles: number | null;
  starkSeconds: number | null;
  groth16Seconds: number;
  risc0Zkvm: string;
}

/**
 * Runs the prover on a batch. Proving needs several GB, so both of its parts
 * run under a memory limit (`ZK_MEMORY`, 6 GB) and spill to swap beyond it: the
 * prover in a systemd scope where that is available, and the Docker container
 * of the Groth16 step through the `docker` wrapper in `zk/bin`.
 */
export async function prove(zkDir: string, inputPath: string, outputPath: string, input: object): Promise<Proof> {
  await writeFile(inputPath, JSON.stringify(input, null, 2), { mode: 0o600 });
  const binary = join(zkDir, "target", "release", "zk-prove");
  const args = ["prove", inputPath, outputPath];
  const limit = (process.env.ZK_MEMORY ?? "6g").toUpperCase();
  const scope = ["--user", "--scope", "-q", "-p", `MemoryMax=${limit}`];
  const capped = spawnSync("systemd-run", [...scope, "true"]).status === 0;
  if (!capped) console.warn("    warning: no systemd user session, so the prover runs without a memory limit");
  await new Promise<void>((resolve, reject) => {
    const child = spawn(capped ? "systemd-run" : binary, capped ? [...scope, binary, ...args] : args, {
      stdio: ["ignore", "inherit", "inherit"],
      env: { ...process.env, PATH: [join(zkDir, "bin"), RISC0_BIN, process.env.PATH].join(delimiter), RUST_LOG: process.env.RUST_LOG ?? "warn" },
    });
    child.on("error", reject);
    child.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`zk-prove exited with ${code}`))));
  });
  return JSON.parse(await readFile(outputPath, "utf8")) as Proof;
}
