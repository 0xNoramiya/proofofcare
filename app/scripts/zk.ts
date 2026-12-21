/**
 * `make zk`: privacy mode. A kader's visits are paid against one RISC Zero
 * proof, and no patient handle, card key or signature goes on-chain.
 *
 *   1. build the prover (`zk/`) and Nethermind's Groth16 verifier for Stellar,
 *      at a pinned commit, with RISC Zero 3.2.0's verifier parameters
 *   2. deploy the verifier and a care_batch tied to the deployment's
 *      care_program, and fund it with TUSD
 *   3. enroll software cards in a card tree kept off-chain; the program's admin
 *      publishes only its root
 *   4. three cards tap; the prover turns the taps into one Groth16 proof
 *   5. altered batches are refused, then the real one pays the kader
 *   6. the same cards cannot be paid again that day, and a revoked root stops
 *
 * Needs `make setup`, `make build`, RISC Zero's tools (rzup) and Docker. Every
 * run deploys new contracts. Public values go to deployments/zk-testnet.json;
 * the taps and card salts stay in app/data/zk (gitignored).
 */
import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import { contract, rpc, xdr } from "@stellar/stellar-sdk";
import { CARE_BATCH_WASM_PATH, ROOT, keypairFromEnv, loadEnv, readDeployment } from "../src/config.ts";
import { ensureBeacon, refreshRateIfOlder } from "../src/operator.ts";
import { POLICY, formatTusd } from "../src/program.ts";
import { DEFAULT_RULE, accountSpec, callAsAccount, ed25519Signer } from "../src/smartaccount.ts";
import {
  careProgramClient,
  decodeError,
  explorerContract,
  explorerTx,
  oracleClient,
  rpcServer,
  signAndSubmit,
  simulationError,
  submit,
  tokenClient,
} from "../src/stellar.ts";
import { SoftwareAuthenticator, sha256, toHex } from "../src/webauthn.ts";
import {
  RISC0_BIN,
  addressXdr,
  batchChallenge,
  batchInput,
  journal,
  leaf,
  newSalt,
  nullifier,
  prove,
  rootOf,
  tree,
  type TappedVisit,
} from "../src/zk.ts";
import { deployContract, uploadWasm } from "./setup.ts";

const ZK = join(ROOT, "zk");
const RECORD_PATH = join(ROOT, "deployments", "zk-testnet.json");
const RUN_DIR = join(ROOT, "app", "data", "zk");
const FUNDING = 1_000_000_000n;
const ENROLLED = 5;
const TAPS = [0, 2, 3];

/**
 * Nethermind's verifier embeds the parameters of RISC Zero 3.0, whose proofs
 * can be forged (GHSA-2hwm-f3w3-mqh4, GHSA-g6qg-9j8p-7j87). The build here
 * replaces that one file with the 3.2.0 parameters. The selector is a hash of
 * all of them, and RISC Zero publishes the 3.2.0 value.
 */
const VERIFIER = {
  repository: "https://github.com/NethermindEth/stellar-risc0-verifier",
  commit: "e8ff6ea202db195352c0141ecc533ff649393fe4",
  risc0Version: "3.2.0",
  selector: "2f34b762",
  /** Its lockfile's ethnum 1.5.2 does not compile on current Rust. */
  ethnum: "1.5.3",
};

interface CareBatch {
  record_batch(args: {
    kader: string;
    card_root: Buffer;
    nullifiers: Buffer[];
    seal: Buffer;
  }): Promise<contract.AssembledTransaction<contract.Result<{ day: bigint; visits: number; amount: bigint }>>>;
  is_root(args: { root: Buffer }): Promise<contract.AssembledTransaction<boolean>>;
  is_spent(args: { nullifier: Buffer }): Promise<contract.AssembledTransaction<boolean>>;
}

let failures = 0;
function check(name: string, pass: boolean, detail: string): void {
  if (!pass) failures++;
  console.log(`    ${pass ? "PASS" : "FAIL"}  ${name}: ${detail}`);
}

function run(command: string, args: string[], cwd: string): void {
  const out = spawnSync(command, args, {
    cwd,
    stdio: ["ignore", "ignore", "pipe"],
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, PATH: [RISC0_BIN, join(homedir(), ".cargo", "bin"), process.env.PATH].join(delimiter) },
  });
  if (out.status !== 0) {
    throw new Error(`${command} ${args.join(" ")} failed: ${(out.stderr || out.error?.message || "").slice(-1500)}`);
  }
}

/** Fetches the verifier's source at the pinned commit and builds it. */
function buildVerifier(): Buffer {
  const dir = join(ZK, "target", "stellar-risc0-verifier");
  if (!existsSync(join(dir, ".git"))) {
    mkdirSync(dir, { recursive: true });
    run("git", ["init", "-q"], dir);
  }
  run("git", ["fetch", "-q", "--depth", "1", VERIFIER.repository, VERIFIER.commit], dir);
  run("git", ["checkout", "-q", "--force", VERIFIER.commit], dir);
  copyFileSync(join(ZK, "verifier", "parameters.json"), join(dir, "contracts", "groth16-verifier", "parameters.json"));
  run("cargo", ["update", "-q", "-p", "ethnum", "--precise", VERIFIER.ethnum], dir);
  run("stellar", ["contract", "build", "--package", "groth16-verifier"], dir);
  return readFileSync(join(dir, "target", "wasm32v1-none", "release", "groth16_verifier.wasm"));
}

async function main(): Promise<void> {
  loadEnv();
  const deployment = readDeployment();
  const server = rpcServer();
  const admin = keypairFromEnv("ADMIN_SECRET");
  const relayer = keypairFromEnv("RELAYER_SECRET");
  const kader = keypairFromEnv("KADER_SECRET").publicKey();
  const kader2 = keypairFromEnv("KADER2_SECRET").publicKey();
  const programId = deployment.careProgram.contractId;
  const record: Record<string, unknown> = { ranAt: new Date().toISOString(), network: "testnet", careProgram: programId };
  const save = () => writeFileSync(RECORD_PATH, `${JSON.stringify(record, null, 2)}\n`);
  mkdirSync(RUN_DIR, { recursive: true });

  console.log("== Proof of Care: privacy mode, a batch of visits proven with RISC Zero ==\n");
  const secondsLeft = 86_400 - (Math.floor(Date.now() / 1000) % 86_400);
  if (secondsLeft < 45 * 60) {
    console.log(`    note: the UTC day ends in ${Math.floor(secondsLeft / 60)} min. A batch only pays on its own day; if proving takes longer, rerun.`);
  }

  console.log("[1/6] Building the prover and the Groth16 verifier contract");
  run("cargo", ["build", "--release", "-p", "host"], ZK);
  const imageId = spawnSync(join(ZK, "target", "release", "zk-prove"), ["image-id"], { encoding: "utf8" }).stdout.trim();
  if (!/^[0-9a-f]{64}$/.test(imageId)) throw new Error("zk-prove did not print its image ID");
  const verifierWasm = buildVerifier();
  const batchWasm = readFileSync(CARE_BATCH_WASM_PATH);
  console.log(`    guest     image ID ${imageId}`);
  console.log(`    verifier  ${createHash("sha256").update(verifierWasm).digest("hex")} (RISC Zero ${VERIFIER.risc0Version} parameters)`);

  console.log("[2/6] Deploying the verifier and care_batch");
  const verifierUpload = await uploadWasm(server, admin, verifierWasm);
  const verifier = await deployContract(server, admin, verifierWasm, verifierUpload.wasmHash, {});
  const selector = await contract.Client.from<{ selector(): Promise<contract.AssembledTransaction<Buffer>> }>({
    contractId: verifier.contractId,
    rpcUrl: deployment.rpcUrl,
    networkPassphrase: deployment.networkPassphrase,
  }).then(async (c) => toHex((await c.selector()).result));
  console.log(`    verifier  ${verifier.contractId}  tx ${verifier.tx}`);
  check(
    "the verifier only accepts proofs of the fixed RISC Zero release",
    selector === VERIFIER.selector,
    `selector 0x${selector}, as published for ${VERIFIER.risc0Version}`,
  );
  const batchUpload = await uploadWasm(server, admin, batchWasm);
  const rpIdHash = sha256(deployment.rpId);
  const batchDeploy = await deployContract(server, admin, batchWasm, batchUpload.wasmHash, {
    config: {
      admin: deployment.adminAccount.contractId,
      program: programId,
      token: deployment.token.contractId,
      verifier: verifier.contractId,
      image_id: Buffer.from(imageId, "hex"),
      rp_id_hash: Buffer.from(rpIdHash),
    },
  });
  const batchId = batchDeploy.contractId;
  const issuerToken = await tokenClient(deployment.token.contractId, keypairFromEnv("ISSUER_SECRET"));
  const fund = await signAndSubmit(await issuerToken.mint({ to: batchId, amount: FUNDING }));
  console.log(`    batch     ${batchId}  tx ${batchDeploy.tx}`);
  console.log(`    funded    ${formatTusd(FUNDING)}  tx ${fund.hash}`);
  record.verifier = { contractId: verifier.contractId, wasmHash: verifierUpload.wasmHash.toString("hex"), deployTx: verifier.tx, ...VERIFIER };
  record.careBatch = { contractId: batchId, wasmHash: batchUpload.wasmHash.toString("hex"), imageId, deployTx: batchDeploy.tx, fundTx: fund.hash };
  save();

  const spec = contract.Spec.fromWasm(batchWasm);
  const client = await contract.Client.from<CareBatch>({
    contractId: batchId,
    rpcUrl: deployment.rpcUrl,
    networkPassphrase: deployment.networkPassphrase,
    publicKey: relayer.publicKey(),
    ...contract.basicNodeSigner(relayer, deployment.networkPassphrase),
  });
  const asAdmin = async (signer: ReturnType<typeof ed25519Signer>, rule: number, method: string, root: Uint8Array) =>
    submit(
      server,
      await callAsAccount(
        server,
        relayer,
        { contractId: batchId, method, args: spec.funcArgsToScVals(method, { root: Buffer.from(root) }) },
        deployment.adminAccount.contractId,
        [signer],
        [rule],
      ),
    );

  console.log(`[3/6] Enrolling ${ENROLLED} software cards off-chain; the admin publishes the tree's root`);
  const cards = Array.from({ length: ENROLLED }, () => ({ auth: new SoftwareAuthenticator(), salt: newSalt() }));
  const levels = tree(cards.map((c) => leaf(c.auth.publicKey, c.salt)));
  const root = rootOf(levels);
  const desk = ed25519Signer(keypairFromEnv("ENROLLER_SECRET"));
  const accountErrors = await accountSpec(server);
  const deskRefused = await asAdmin(desk, deployment.adminAccount.enrollmentDesk.ruleId, "add_root", root).then(
    () => undefined,
    (err: unknown) => decodeError(decodeError(err).detail, accountErrors),
  );
  const added = await asAdmin(ed25519Signer(admin), DEFAULT_RULE, "add_root", root);
  console.log(`    root      ${toHex(root)}  tx ${added.hash}`);
  check(
    "only the program's admin can publish a root; the enrollment desk key is refused",
    deskRefused?.code === 3002 && (await client.is_root({ root: Buffer.from(root) })).result,
    deskRefused ? `${deskRefused.name} (#${deskRefused.code})` : "accepted",
  );

  console.log(`[4/6] ${TAPS.length} cards tap, and the prover proves the batch (several minutes)`);
  await refreshRateIfOlder(await oracleClient(deployment.fxOracle.contractId, keypairFromEnv("OPERATOR_SECRET")), POLICY.maxPriceAge / 2);
  const { beacon } = await ensureBeacon(await careProgramClient(programId, keypairFromEnv("OPERATOR_SECRET")));
  const program = await careProgramClient(programId);
  const day = BigInt((await program.today()).result);
  const contractXdr = addressXdr(batchId);
  const kaderXdr = addressXdr(kader);
  const visits: TappedVisit[] = cards.map((card, i) => ({ ...card, i })).filter(({ i }) => TAPS.includes(i)).map(({ auth, salt, i }) => {
    const nonce = new Uint8Array(randomBytes(16));
    return {
      card: { pubkey: auth.publicKey, salt },
      leafIndex: i,
      nonce,
      assertion: auth.getAssertion({
        rpId: deployment.rpId,
        origin: deployment.origin,
        challenge: batchChallenge(contractXdr, kaderXdr, day, beacon, nonce),
      }),
    };
  });
  const proof = await prove(
    ZK,
    join(RUN_DIR, "batch.json"),
    join(RUN_DIR, "proof.json"),
    batchInput({ contract: contractXdr, kader: kaderXdr, rpIdHash, levels, day, beacon, visits }),
  );
  const nullifiers = visits.map((v) => Buffer.from(nullifier(contractXdr, v.card.salt, day)));
  const expected = journal({ contract: contractXdr, kader: kaderXdr, cardRoot: root, rpIdHash, day, beacon, nullifiers });
  check(
    "the proof is of this batch, from the guest care_batch trusts",
    proof.imageId === imageId && proof.journal === toHex(expected) && proof.seal.startsWith(VERIFIER.selector),
    `${proof.cycles ?? "?"} cycles, STARK ${proof.starkSeconds?.toFixed(0) ?? "?"} s, Groth16 ${proof.groth16Seconds.toFixed(0)} s, seal ${proof.seal.length / 2} bytes`,
  );

  console.log("[5/6] Altered batches are refused, then the real one pays");
  const seal = Buffer.from(proof.seal, "hex");
  const batch = { kader, card_root: Buffer.from(root), nullifiers, seal };
  const errorOf = async (args: Parameters<CareBatch["record_batch"]>[0]) => {
    const e = simulationError(await client.record_batch(args), spec);
    return e ? `${e.name}${e.code === undefined ? "" : ` (#${e.code})`}` : "accepted";
  };
  const bent = Buffer.from(seal);
  bent.writeUInt8(bent.readUInt8(100) ^ 1, 100);
  const stale = Buffer.from(seal);
  Buffer.from("73c457ba", "hex").copy(stale);
  const altered = {
    "another kader submits it as their own": { ...batch, kader: kader2 },
    "a fourth visit is added": { ...batch, nullifiers: [...nullifiers, randomBytes(32)] },
    "one byte of the proof is changed": { ...batch, seal: bent },
    "the proof claims RISC Zero 3.0, whose proofs can be forged": { ...batch, seal: stale },
  };
  for (const [name, args] of Object.entries(altered)) {
    const error = await errorOf(args);
    check(`refused when ${name}`, error === "InvalidProof (#7)", error);
  }

  const token = await tokenClient(deployment.token.contractId);
  const balance = async () => (await token.balance({ id: kader })).result;
  const quote = (await program.quote()).result.unwrap();
  const before = await balance();
  const paid = await signAndSubmit(await client.record_batch(batch), spec);
  const earned = (await balance()) - before;
  console.log(`    batch     tx ${paid.hash}`);
  check(
    "the relayer submits the proof and the kader is paid for each visit",
    earned === quote * BigInt(TAPS.length),
    `+${formatTusd(earned)} (${TAPS.length} x ${formatTusd(quote)})`,
  );
  const onChain = await transactionBytes(server, paid.hash);
  const secrets = visits.flatMap((v) => [
    v.card.pubkey.slice(1, 33),
    v.card.pubkey.slice(33),
    v.card.salt,
    v.nonce,
    leaf(v.card.pubkey, v.card.salt),
    sha256(v.assertion.clientDataJSON),
  ]);
  const leaks = secrets.filter((s) => onChain.includes(Buffer.from(s)));
  check(
    "the transaction holds no card key, salt, nonce or tap",
    leaks.length === 0 && nullifiers.every((n) => onChain.includes(n)),
    `${onChain.length} bytes of envelope, result and events searched; only ${nullifiers.length} nullifiers`,
  );

  console.log("[6/6] Replay and revocation");
  const replay = await errorOf(batch);
  check("the same batch cannot be paid twice", replay === "NullifierUsed (#6)", replay);
  const revoked = await asAdmin(ed25519Signer(admin), DEFAULT_RULE, "revoke_root", root);
  const afterRevoke = await errorOf(batch);
  console.log(`    revoked   tx ${revoked.hash}`);
  check("no batch is accepted against a revoked root", afterRevoke === "UnknownRoot (#4)", afterRevoke);

  record.batch = {
    kader,
    day: day.toString(),
    cardRoot: toHex(root),
    addRootTx: added.hash,
    visits: TAPS.length,
    nullifiers: nullifiers.map((n) => n.toString("hex")),
    recordTx: paid.hash,
    amount: earned.toString(),
    revokeRootTx: revoked.hash,
  };
  record.proof = { ...proof, journal: undefined };
  save();

  console.log("\n== Summary ==");
  console.log(`  care_batch     ${explorerContract(batchId)}`);
  console.log(`  verifier       ${explorerContract(verifier.contractId)}`);
  console.log(`  paid batch     ${explorerTx(paid.hash)}`);
  console.log(`  Public values written to ${RECORD_PATH.slice(ROOT.length)}.`);
  if (failures > 0) {
    console.log(`\nZK FAILED (${failures} check(s))`);
    process.exit(1);
  }
  console.log("\nZK PASSED");
}

/** Everything the ledger keeps about a transaction: envelope, result, meta and events. */
async function transactionBytes(server: rpc.Server, hash: string): Promise<Buffer> {
  const tx = await server.getTransaction(hash);
  if (tx.status !== rpc.Api.GetTransactionStatus.SUCCESS) throw new Error(`transaction ${hash} is ${tx.status}`);
  const parts: Uint8Array[] = [tx.envelopeXdr.toXDR(), tx.resultXdr.toXDR(), tx.resultMetaXdr.toXDR()];
  for (const events of tx.events?.contractEventsXdr ?? []) for (const e of events) parts.push((e as xdr.ContractEvent).toXDR());
  return Buffer.concat(parts.map((p) => Buffer.from(p)));
}

main().catch((err: unknown) => {
  console.error(`\nZK FAILED: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
