/**
 * `make cctp`: USDC from Arc testnet into a grant's deposit address on
 * Stellar with Circle's CCTP v2, then a visit paid from that USDC.
 *
 *   1. an Arc testnet wallet (created once, kept in .env.cctp); it needs
 *      testnet USDC from Circle's faucet, which also pays its gas
 *   2. a care_program paid in Circle's testnet USDC, the kader's USDC
 *      trustline, and a grant_receiver for the program
 *   3. a preflight on testnet: the receiver accepts the grant address and
 *      reaches Circle's MessageTransmitter
 *   4. the burn on Arc, naming the receiver and the grant address
 *   5. Circle's attestation, then receive on Stellar: the USDC reaches the
 *      grant's address, and the token's transfer event carries the grant ID
 *   6. a software card's visit paid from the bridged USDC
 *
 * Needs `make setup` first (its keys, oracle and uploaded care_program Wasm).
 * Progress is saved to deployments/cctp-testnet.json after every step, so a
 * burn waiting for its attestation is resumed on the next run, never repeated.
 */
import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Asset, Operation } from "@stellar/stellar-sdk";
import { formatUnits, type Hex } from "viem";
import { generatePrivateKey } from "viem/accounts";
import {
  CCTP,
  arcClients,
  arcToStellarUnits,
  arcUsdcBalance,
  burnFeeBps,
  burnForGrant,
  irisUrl,
  preflightReceive,
  receiveForGrant,
  waitForAttestation,
} from "../src/cctp.ts";
import {
  GRANT_RECEIVER_WASM_PATH,
  ROOT,
  WASM_PATH,
  keypairFromEnv,
  loadEnv,
  readDeployment,
} from "../src/config.ts";
import { grantAddress, grantDeposits, totalsByGrant } from "../src/grants.ts";
import { ensureBeacon, refreshRateIfOlder } from "../src/operator.ts";
import { POLICY, PROGRAM_DAYS, SERVICE_TB_VISIT, splitPayout } from "../src/program.ts";
import {
  careProgramClient,
  explorerContract,
  explorerTx,
  oracleClient,
  rpcServer,
  signAndSubmit,
  submitOperation,
  tokenClient,
} from "../src/stellar.ts";
import { SoftwareAuthenticator, derToCompactLowS, sha256 } from "../src/webauthn.ts";
import { buildContract, deployContract, endsInDays, policyArg, uploadWasm } from "./setup.ts";

const CCTP_ENV_PATH = join(ROOT, ".env.cctp");
const RECORD_PATH = join(ROOT, "deployments", "cctp-testnet.json");
const GRANT_ID = 1n;
/** USDC to bridge, 6 decimals. A visit needs about 2.7 USDC at the posted rate. */
const AMOUNT = BigInt(process.env.CCTP_AMOUNT ?? "5000000");
/** Kept on Arc for gas, which is paid in USDC there. */
const GAS_RESERVE = 500_000n;

interface CctpRecord {
  arcAddress: string;
  program?: { contractId: string; deployTx: string; token: string; admin: string; oracle: string };
  receiver?: { contractId: string; deployTx: string; uploadTx: string };
  kaderTrustlineTx?: string;
  registerKaderTx?: string;
  grant?: { id: string; address: string };
  preflight?: string;
  burn?: { amount: string; maxFee: string; approveTx?: string; burnTx: string; at: string };
  received?: { tx: string; amount: string; grant: string; transferEventGrant: string };
  visit?: { enrollTx: string; visitTx: string; total: string; upfront: string; kaderDelta: string };
}

const usdc = (stroops: bigint) => `${formatUnits(stroops, 7)} USDC`;
const arcTx = (hash: string) => `${CCTP.arc.explorer}/tx/${hash}`;

function arcKey(): Hex {
  if (existsSync(CCTP_ENV_PATH)) {
    const match = /^CCTP_ARC_SECRET=(0x[0-9a-f]{64})$/m.exec(readFileSync(CCTP_ENV_PATH, "utf8"));
    if (match) return match[1] as Hex;
  }
  const key = generatePrivateKey();
  writeFileSync(CCTP_ENV_PATH, `# Throwaway Arc testnet wallet for make cctp. Do not commit.\nCCTP_ARC_SECRET=${key}\n`, {
    mode: 0o600,
  });
  chmodSync(CCTP_ENV_PATH, 0o600);
  return key;
}

function readRecord(arcAddress: string, admin: string): CctpRecord {
  if (existsSync(RECORD_PATH)) {
    const record = JSON.parse(readFileSync(RECORD_PATH, "utf8")) as CctpRecord;
    // Resume an unfinished run; a finished one starts over with a new program.
    // Before the burn, a program whose admin is no longer in .env (make setup
    // ran since) is replaced too. After the burn the run is always resumed.
    const sameKeys = record.program?.admin === admin;
    if (record.arcAddress === arcAddress && !record.visit && (record.burn || sameKeys)) return record;
  }
  return { arcAddress };
}

async function main(): Promise<void> {
  loadEnv();
  const deployment = readDeployment();
  const server = rpcServer();
  const admin = keypairFromEnv("ADMIN_SECRET");
  const operator = keypairFromEnv("OPERATOR_SECRET");
  const relayer = keypairFromEnv("RELAYER_SECRET");
  const kaderKeys = keypairFromEnv("KADER_SECRET");
  const kader = kaderKeys.publicKey();

  console.log("== Proof of Care: USDC from Arc testnet to a grant's deposit address (Circle CCTP v2) ==\n");
  const arc = arcClients(arcKey());
  const record = readRecord(arc.account.address, admin.publicKey());
  const save = () => writeFileSync(RECORD_PATH, `${JSON.stringify(record, null, 2)}\n`);

  console.log("[1/6] Arc testnet wallet (gas is paid in USDC)");
  const balance = await arcUsdcBalance(arc);
  console.log(`    address   ${arc.account.address}`);
  console.log(`    balance   ${formatUnits(balance, CCTP.arc.usdcDecimals)} USDC`);

  if (!record.program || !record.receiver) {
    console.log("[2/6] Deploying a care_program paid in Circle's testnet USDC, and its grant_receiver");
    buildContract();
    const programWasm = readFileSync(WASM_PATH);
    const programDeploy = await deployContract(server, admin, programWasm, Buffer.from(deployment.careProgram.wasmHash, "hex"), {
      admin: admin.publicKey(),
      operator: operator.publicKey(),
      token: CCTP.stellar.usdc,
      oracle: deployment.fxOracle.contractId,
      rp_id_hash: Buffer.from(sha256(deployment.rpId)),
      // These USDC programs are only for this run. The admin key stands in for the donor.
      policy: policyArg({ donor: admin.publicKey(), endsAt: endsInDays(PROGRAM_DAYS) }),
    });
    record.program = {
      contractId: programDeploy.contractId,
      deployTx: programDeploy.tx,
      token: CCTP.stellar.usdc,
      admin: admin.publicKey(),
      oracle: deployment.fxOracle.contractId,
    };
    save();
    console.log(`    program   ${programDeploy.contractId}  tx ${programDeploy.tx}`);

    const receiverWasm = readFileSync(GRANT_RECEIVER_WASM_PATH);
    const upload = await uploadWasm(server, admin, receiverWasm);
    const receiverDeploy = await deployContract(server, admin, receiverWasm, upload.wasmHash, {
      message_transmitter: CCTP.stellar.messageTransmitter,
      token: CCTP.stellar.usdc,
      program: programDeploy.contractId,
    });
    record.receiver = { contractId: receiverDeploy.contractId, deployTx: receiverDeploy.tx, uploadTx: upload.tx };
    record.grant = { id: GRANT_ID.toString(), address: grantAddress(programDeploy.contractId, GRANT_ID) };
    save();
    console.log(`    receiver  ${receiverDeploy.contractId}  tx ${receiverDeploy.tx}`);

    const trust = await submitOperation(
      server,
      kaderKeys,
      Operation.changeTrust({ asset: new Asset("USDC", CCTP.stellar.usdcIssuer) }),
      { soroban: false },
    );
    record.kaderTrustlineTx = trust.hash;
    const program = await careProgramClient(programDeploy.contractId, admin);
    record.registerKaderTx = (await signAndSubmit(await program.register_kader({ kader }), program.spec)).hash;
    save();
    console.log(`    kader     ${kader} (USDC trustline, registered)`);
  } else {
    console.log("[2/6] Resuming with the program and receiver of the unfinished run");
    console.log(`    program   ${record.program.contractId}`);
    console.log(`    receiver  ${record.receiver.contractId}`);
  }
  const programId = record.program.contractId;
  const receiverId = record.receiver.contractId;
  const grant = record.grant!;
  console.log(`    grant ${grant.id}   ${grant.address}`);

  if (!record.burn) {
    console.log("[3/6] Preflight: simulating receive with a sample message and a dummy attestation");
    const error = await preflightReceive(server, relayer, receiverId, grant.address);
    record.preflight = error.split(";")[0] ?? error;
    save();
    console.log(`    the receiver accepted the grant address and reached the MessageTransmitter (${record.preflight})`);

    if (balance < AMOUNT + GAS_RESERVE) {
      console.log(
        `\nThe Arc wallet needs at least ${formatUnits(AMOUNT + GAS_RESERVE, 6)} USDC on Arc Testnet before the burn.\n` +
          `Request testnet USDC at https://faucet.circle.com (network: Arc Testnet) for\n    ${arc.account.address}\n` +
          "then run make cctp again: it continues with this program and receiver.",
      );
      process.exit(2);
    }
    console.log(`[4/6] Burning ${formatUnits(AMOUNT, 6)} USDC on Arc for grant ${grant.id}`);
    const feeBps = await burnFeeBps();
    const burn = await burnForGrant(arc, { amount: AMOUNT, receiverId, depositAddress: grant.address, feeBps });
    record.burn = {
      amount: AMOUNT.toString(),
      maxFee: burn.maxFee.toString(),
      approveTx: burn.approveTx,
      burnTx: burn.burnTx,
      at: new Date().toISOString(),
    };
    save();
    if (burn.approveTx) console.log(`    approve   ${arcTx(burn.approveTx)}`);
    console.log(`    burn      ${arcTx(burn.burnTx)} (max fee ${formatUnits(burn.maxFee, 6)} USDC at ${feeBps} bps)`);
  } else {
    console.log(`[3/6] Preflight passed in the earlier run`);
    console.log(`[4/6] Resuming the earlier burn: ${arcTx(record.burn.burnTx)}`);
  }

  if (!record.received) {
    console.log(`[5/6] Waiting for Circle's attestation (${irisUrl()}), then receiving on Stellar`);
    let last = "";
    const attested = await waitForAttestation(record.burn.burnTx as Hex, {
      onWait: (status) => {
        if (status !== last) console.log(`    attestation: ${status}`);
        last = status;
      },
    });
    const token = await tokenClient(CCTP.stellar.usdc);
    const before = (await token.balance({ id: programId })).result;
    const startLedger = (await server.getLatestLedger()).sequence;
    const out = await receiveForGrant(server, relayer, receiverId, attested);
    const after = (await token.balance({ id: programId })).result;
    const totals = totalsByGrant(await grantDeposits(server, CCTP.stellar.usdc, programId, startLedger));
    const eventAmount = totals.get(GRANT_ID) ?? 0n;
    record.received = {
      tx: out.hash,
      amount: out.amount.toString(),
      grant: out.grant.toString(),
      transferEventGrant: eventAmount.toString(),
    };
    save();
    console.log(`    receive   tx ${out.hash}`);
    const expected = arcToStellarUnits(AMOUNT - BigInt(record.burn.maxFee));
    check("the USDC reached the program through the grant's address", after - before === out.amount, `program +${usdc(after - before)}`);
    check("the USDC transfer event carries the grant ID", eventAmount === out.amount && out.grant === GRANT_ID, `grant ${out.grant}: ${usdc(eventAmount)}`);
    check("at most Circle's fee was kept", out.amount >= expected, `${usdc(out.amount)} of ${usdc(arcToStellarUnits(AMOUNT))} burned`);
  } else {
    console.log(`[5/6] Received in the earlier run: tx ${record.received.tx}`);
  }

  console.log("[6/6] A card tap pays a visit from the bridged USDC");
  if (record.program.admin !== admin.publicKey()) {
    console.log("    SKIP  make setup ran since this program was deployed, so its admin and operator keys are gone");
    return;
  }
  if (record.program.oracle === deployment.fxOracle.contractId) {
    await refreshRateIfOlder(await oracleClient(record.program.oracle, operator), POLICY.maxPriceAge / 2);
  }
  const adminProgram = await careProgramClient(programId, admin);
  const relayProgram = await careProgramClient(programId, relayer);
  const card = new SoftwareAuthenticator();
  const patient = randomBytes(32);
  const enroll = await signAndSubmit(
    await adminProgram.enroll({ patient, pubkey: Buffer.from(card.publicKey), cred_id: Buffer.from(card.credentialId) }),
    adminProgram.spec,
  );
  const { beacon } = await ensureBeacon(await careProgramClient(programId, operator));
  const visit = { patient, kader, service: SERVICE_TB_VISIT, nonce: randomBytes(16), beacon };
  const challenge = (await relayProgram.challenge({ visit })).result;
  const a = card.getAssertion({ rpId: deployment.rpId, origin: deployment.origin, challenge });
  const usdcToken = await tokenClient(CCTP.stellar.usdc);
  const kaderBefore = (await usdcToken.balance({ id: kader })).result;
  const total = (await relayProgram.quote()).result.unwrap();
  const paid = await signAndSubmit(
    await relayProgram.record_visit({
      visit,
      auth_data: Buffer.from(a.authenticatorData),
      client_data_json: Buffer.from(a.clientDataJSON),
      sig: Buffer.from(derToCompactLowS(a.signatureDer)),
    }),
    relayProgram.spec,
  );
  const kaderDelta = (await usdcToken.balance({ id: kader })).result - kaderBefore;
  const { upfront } = splitPayout(total, POLICY.upfrontBps);
  record.visit = {
    enrollTx: enroll.hash,
    visitTx: paid.hash,
    total: total.toString(),
    upfront: upfront.toString(),
    kaderDelta: kaderDelta.toString(),
  };
  save();
  console.log(`    visit     tx ${paid.hash}`);
  check("a card tap pays the kader from the bridged USDC", kaderDelta === upfront, `+${usdc(kaderDelta)} (70% of ${usdc(total)})`);

  console.log("\n== Summary ==");
  console.log(`  program        ${explorerContract(programId)}`);
  console.log(`  grant_receiver ${explorerContract(receiverId)}`);
  console.log(`  burn on Arc    ${arcTx(record.burn.burnTx)}`);
  console.log(`  receive        ${explorerTx(record.received!.tx)}`);
  console.log(`  paid visit     ${explorerTx(paid.hash)}`);
  console.log(`  Public values written to ${RECORD_PATH.slice(ROOT.length)}.`);
  if (failures > 0) {
    console.log(`\nCCTP FAILED (${failures} check(s))`);
    process.exit(1);
  }
  console.log("\nCCTP PASSED");
}

let failures = 0;
function check(name: string, pass: boolean, detail: string): void {
  if (!pass) failures++;
  console.log(`    ${pass ? "PASS" : "FAIL"}  ${name}: ${detail}`);
}

main().catch((err: unknown) => {
  console.error(`\nCCTP FAILED: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
