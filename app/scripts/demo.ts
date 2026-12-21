// `make demo`: the whole flow, headless, against a fresh testnet deployment.
// A software authenticator stands in for the patient's card; no hardware needed.
//
//  1. setup (fresh keys and contracts)
//  2. enroll a software-authenticator patient
//  3. visit: challenge, sign, record_visit; the kader's balance must rise by the tariff
//  4. replay the same payload: expect NonceUsed (and submit it on-chain for a failed tx hash)
//  5. swap the second kader in after signing: expect BadClientData
//  6. summary; exit non-zero if any expectation failed
import { randomBytes } from "node:crypto";
import { BASE_FEE, TransactionBuilder, type Keypair, type Transaction } from "@stellar/stellar-sdk";
import { keypairFromEnv, writeDeployment, type DemoRecord } from "../src/config.ts";
import {
  TESTNET,
  TxError,
  careProgramClient,
  decodeError,
  explorerContract,
  explorerTx,
  rpcServer,
  signAndSubmit,
  submit,
  tokenClient,
  type CareProgram,
  type Visit,
} from "../src/stellar.ts";
import { SoftwareAuthenticator, derToCompactLowS, toHex } from "../src/webauthn.ts";
import { TARIFF, formatTusd, runSetup } from "./setup.ts";

const SERVICE_TB_VISIT = 1;

interface Check {
  name: string;
  pass: boolean;
  detail: string;
}

const checks: Check[] = [];
function expectThat(name: string, pass: boolean, detail: string): void {
  checks.push({ name, pass, detail });
  console.log(`    ${pass ? "PASS" : "FAIL"}  ${name}: ${detail}`);
}

type RecordVisitArgs = Parameters<CareProgram["record_visit"]>[0];

/**
 * Re-sends a record_visit with the footprint and resources of an earlier,
 * successful one, skipping simulation, so the rejection lands on-chain as a
 * failed transaction anyone can inspect.
 */
async function sendWithoutSimulation(relayer: Keypair, built: Transaction): Promise<TxError> {
  const envelope = built.toEnvelope();
  if (envelope.type !== "envelopeTypeTx" || envelope.v1.tx.ext.type !== "sorobanData") {
    throw new Error("expected a prepared Soroban transaction");
  }
  const server = rpcServer();
  const account = await server.getAccount(relayer.publicKey());
  const tx = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase: TESTNET.networkPassphrase,
  })
    .addOperation(envelope.v1.tx.operations[0]!)
    .setSorobanData(envelope.v1.tx.ext.sorobanData)
    .setTimeout(120)
    .build();
  tx.sign(relayer);
  try {
    await submit(server, tx);
  } catch (err) {
    if (err instanceof TxError && err.hash) return err;
    throw err;
  }
  throw new Error("replayed transaction unexpectedly succeeded");
}

async function main(): Promise<void> {
  console.log("== Proof of Care demo: fresh deployment on Stellar testnet ==\n");
  const deployment = await runSetup((line) => console.log(line));
  const { rpId, origin } = deployment;
  const kader = deployment.accounts.kader;
  const kader2 = deployment.accounts.kader2;

  const admin = keypairFromEnv("ADMIN_SECRET");
  const relayer = keypairFromEnv("RELAYER_SECRET");
  const adminProgram = await careProgramClient(deployment.careProgram.contractId, admin);
  const relayProgram = await careProgramClient(deployment.careProgram.contractId, relayer);
  const spec = relayProgram.spec;
  const token = await tokenClient(deployment.token.contractId);
  const balanceOf = async (id: string) => (await token.balance({ id })).result;

  console.log("\n[demo 1/4] Enrolling a software-authenticator patient card");
  const card = new SoftwareAuthenticator();
  const patient = randomBytes(32);
  const enroll = await signAndSubmit(
    await adminProgram.enroll({
      patient,
      pubkey: Buffer.from(card.publicKey),
      cred_id: Buffer.from(card.credentialId),
    }),
    spec,
  );
  console.log(`    patient  ${toHex(patient)} (random pseudonymous handle)`);
  console.log(`    tx ${enroll.hash}`);

  console.log("\n[demo 2/4] Visit: challenge from the contract, card signs, relayer submits");
  const visit: Visit = { patient, kader, service: SERVICE_TB_VISIT, nonce: randomBytes(16) };
  const challenge = (await relayProgram.challenge({ visit })).result;
  console.log(`    challenge ${toHex(challenge)} (simulated challenge(visit))`);
  const assertion = card.getAssertion({ rpId, origin, challenge });
  const payload: RecordVisitArgs = {
    visit,
    auth_data: Buffer.from(assertion.authenticatorData),
    client_data_json: Buffer.from(assertion.clientDataJSON),
    sig: Buffer.from(derToCompactLowS(assertion.signatureDer)),
  };
  const before = await balanceOf(kader);
  const visitTx = await relayProgram.record_visit(payload);
  const paid = await signAndSubmit(visitTx, spec);
  const after = await balanceOf(kader);
  console.log(`    tx ${paid.hash}`);
  console.log(`    ${explorerTx(paid.hash)}`);
  console.log(`    kader balance ${formatTusd(before)} -> ${formatTusd(after)}`);
  expectThat(
    "visit pays the kader exactly the tariff",
    after - before === TARIFF,
    `+${formatTusd(after - before)}`,
  );
  expectThat(
    "nonce is marked used",
    (await relayProgram.is_used({ nonce: visit.nonce })).result === true,
    `is_used(${toHex(visit.nonce)})`,
  );

  console.log("\n[demo 3/4] Replaying the same signed payload");
  const replay = await relayProgram.record_visit(payload);
  const replayError =
    replay.simulation && "error" in replay.simulation
      ? decodeError(replay.simulation.error, spec)
      : undefined;
  expectThat(
    "replay is rejected in simulation",
    replayError?.name === "NonceUsed",
    replayError ? `${replayError.name} (#${replayError.code})` : "simulation succeeded",
  );
  let replayRejectedTx: string | undefined;
  if (visitTx.built) {
    const failed = await sendWithoutSimulation(relayer, visitTx.built);
    replayRejectedTx = failed.hash;
    const onChain = failed.decoded ? decodeError(failed.decoded.detail, spec) : undefined;
    console.log(`    failed tx ${failed.hash}`);
    console.log(`    ${explorerTx(failed.hash!)}`);
    // The RPC returns diagnostic events for failed transactions, so the
    // rejection reason is read from the chain, not assumed.
    expectThat(
      "replay submitted on-chain fails with NonceUsed",
      onChain?.name === "NonceUsed",
      onChain ? `txFailed, ${onChain.name} (#${onChain.code}) in diagnostic events` : failed.message,
    );
  }
  expectThat(
    "kader was paid only once",
    (await balanceOf(kader)) === after,
    formatTusd(await balanceOf(kader)),
  );

  console.log("\n[demo 4/4] Swapping in the second registered kader after the card signed");
  const signed: Visit = { patient, kader, service: SERVICE_TB_VISIT, nonce: randomBytes(16) };
  const signedChallenge = (await relayProgram.challenge({ visit: signed })).result;
  const second = card.getAssertion({ rpId, origin, challenge: signedChallenge });
  const swapped = await relayProgram.record_visit({
    visit: { ...signed, kader: kader2 },
    auth_data: Buffer.from(second.authenticatorData),
    client_data_json: Buffer.from(second.clientDataJSON),
    sig: Buffer.from(derToCompactLowS(second.signatureDer)),
  });
  const swapError =
    swapped.simulation && "error" in swapped.simulation
      ? decodeError(swapped.simulation.error, spec)
      : undefined;
  expectThat(
    "swapped kader is rejected",
    swapError?.name === "BadClientData",
    swapError ? `${swapError.name} (#${swapError.code})` : "simulation succeeded",
  );
  expectThat("second kader received nothing", (await balanceOf(kader2)) === 0n, formatTusd(await balanceOf(kader2)));

  const demo: DemoRecord = {
    ranAt: new Date().toISOString(),
    patientHandle: toHex(patient),
    enrollTx: enroll.hash,
    visitTx: paid.hash,
    amount: TARIFF.toString(),
    kaderBalanceBefore: before.toString(),
    kaderBalanceAfter: after.toString(),
    ...(replayRejectedTx ? { replayRejectedTx } : {}),
    replayError: replayError?.name ?? "none",
    swappedKaderError: swapError?.name ?? "none",
  };
  writeDeployment({ ...deployment, demo });

  const failed = checks.filter((c) => !c.pass);
  const width = Math.max(...checks.map((c) => c.name.length));
  console.log("\n== Summary ==");
  console.log(`  ${"Check".padEnd(width)}  Result  Detail`);
  for (const c of checks) {
    console.log(`  ${c.name.padEnd(width)}  ${(c.pass ? "PASS" : "FAIL").padEnd(6)}  ${c.detail}`);
  }
  console.log("");
  console.log(`  care_program  ${explorerContract(deployment.careProgram.contractId)}`);
  console.log(`  TUSD (SAC)    ${explorerContract(deployment.token.contractId)}`);
  console.log(`  paid visit    ${explorerTx(paid.hash)}`);
  if (replayRejectedTx) console.log(`  failed replay ${explorerTx(replayRejectedTx)}`);
  console.log("  Public values written to deployments/testnet.json; secrets to .env.");
  console.log(`\n${failed.length === 0 ? "DEMO PASSED" : `DEMO FAILED (${failed.length} check(s))`}`);
  if (failed.length > 0) process.exitCode = 1;
}

main().catch((err: unknown) => {
  console.error(`\nDEMO FAILED: ${err instanceof Error ? err.message : String(err)}`);
  if (err instanceof TxError && err.hash) console.error(`  tx ${explorerTx(err.hash)}`);
  process.exitCode = 1;
});
