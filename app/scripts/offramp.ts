/**
 * `make offramp`: a kader cashes out a visit payment through Stellar's public
 * test anchor (SEP-10 sign-in, SEP-24 interactive withdrawal). Simulated: the
 * test anchor's payout to a bank is a test, and no rupiah or dollars move.
 *
 *   1. deploy a care_program paid in Circle's testnet USDC (the asset the test
 *      anchor accepts), with the deployment's fx_oracle and Wasm
 *   2. a throwaway donor buys testnet USDC on the testnet DEX with friendbot
 *      XLM and pays it to grant 1's deposit address
 *   3. a software card's tap pays the kader in USDC
 *   4. the kader signs in to the anchor (SEP-10) and starts a withdrawal of that
 *      payment, rounded down to cents (SEP-24); headless Chromium fills the
 *      anchor's form with fictional bank details
 *   5. the kader sends the USDC to the anchor with its memo; the anchor reports
 *      the withdrawal completed
 *
 * Needs `make setup` first. Every run deploys a new program. Public values go
 * to deployments/offramp-testnet.json.
 */
import { randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Asset, Keypair, Operation } from "@stellar/stellar-sdk";
import { chromium } from "playwright";
import { TEST_ANCHOR_DOMAIN, anchorFromToml, payAnchor, signIn, startWithdrawal, waitForStatus } from "../src/anchor.ts";
import { CCTP } from "../src/cctp.ts";
import { ROOT, WASM_PATH, keypairFromEnv, loadEnv, readDeployment } from "../src/config.ts";
import { depositToGrant, grantAddress } from "../src/grants.ts";
import { ensureBeacon, refreshRateIfOlder } from "../src/operator.ts";
import { POLICY, PROGRAM_DAYS, SERVICE_TB_VISIT, splitPayout } from "../src/program.ts";
import {
  careProgramClient,
  explorerContract,
  explorerTx,
  friendbot,
  oracleClient,
  rpcServer,
  signAndSubmit,
  submitOperation,
  tokenClient,
} from "../src/stellar.ts";
import { SoftwareAuthenticator, derToCompactLowS, sha256 } from "../src/webauthn.ts";
import { deployContract, endsInDays, policyArg } from "./setup.ts";

const RECORD_PATH = join(ROOT, "deployments", "offramp-testnet.json");
const USDC = new Asset("USDC", CCTP.stellar.usdcIssuer);
const GRANT_ID = 1n;
/** What the donor buys and gives: enough for one visit and its held share. */
const DONATION = 50_000_000n;
/** Fictional details for the anchor's form. The test anchor pays out nothing. */
const BANK_DETAILS = { name: "Test", surname: "Kader", email: "kader@example.com", bank: "Test Bank", account: "0000000000" };

/** Stroops (7 decimals) as a Stellar amount string. */
const amount = (stroops: bigint) => {
  const whole = stroops / 10_000_000n;
  const frac = (stroops % 10_000_000n).toString().padStart(7, "0").replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : whole.toString();
};

let failures = 0;
function check(name: string, pass: boolean, detail: string): void {
  if (!pass) failures++;
  console.log(`    ${pass ? "PASS" : "FAIL"}  ${name}: ${detail}`);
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
  const record: Record<string, unknown> = { ranAt: new Date().toISOString(), network: "testnet", anchor: TEST_ANCHOR_DOMAIN };
  const save = () => writeFileSync(RECORD_PATH, `${JSON.stringify(record, null, 2)}\n`);

  console.log("== Proof of Care: a kader cashes out through Stellar's test anchor (SEP-24) ==");
  console.log("Simulated: the test anchor's payout to a bank is a test. No rupiah or dollars move.\n");

  const donor = Keypair.random();
  console.log("[1/5] Deploying a care_program paid in Circle's testnet USDC");
  const programDeploy = await deployContract(server, admin, readFileSync(WASM_PATH), Buffer.from(deployment.careProgram.wasmHash, "hex"), {
    admin: admin.publicKey(),
    operator: operator.publicKey(),
    token: CCTP.stellar.usdc,
    oracle: deployment.fxOracle.contractId,
    rp_id_hash: Buffer.from(sha256(deployment.rpId)),
    policy: policyArg({ donor: donor.publicKey(), endsAt: endsInDays(PROGRAM_DAYS) }),
  });
  const programId = programDeploy.contractId;
  record.program = { contractId: programId, deployTx: programDeploy.tx, token: CCTP.stellar.usdc };
  save();
  console.log(`    program   ${programId}  tx ${programDeploy.tx}`);

  console.log("[2/5] A donor funds grant 1 with testnet USDC bought on the testnet DEX");
  await friendbot(server, donor.publicKey());
  await submitOperation(server, donor, Operation.changeTrust({ asset: USDC }), { soroban: false });
  const bought = await submitOperation(
    server,
    donor,
    Operation.pathPaymentStrictReceive({
      sendAsset: Asset.native(),
      sendMax: "1000",
      destination: donor.publicKey(),
      destAsset: USDC,
      destAmount: amount(DONATION),
      path: [],
    }),
    { soroban: false },
  ).catch((err: unknown) => {
    throw new Error(`no XLM to USDC offer on the testnet DEX could fill ${amount(DONATION)} USDC: ${(err as Error).message}`);
  });
  console.log(`    donor     ${donor.publicKey()} (throwaway) bought ${amount(DONATION)} USDC  tx ${bought.hash}`);
  const grant = grantAddress(programId, GRANT_ID);
  const deposit = await depositToGrant(server, donor, CCTP.stellar.usdc, grant, DONATION);
  console.log(`    grant 1   ${grant}  +${amount(DONATION)} USDC  tx ${deposit.hash}`);
  record.donation = { donor: donor.publicKey(), buyTx: bought.hash, grant, depositTx: deposit.hash, amount: DONATION.toString() };
  save();

  console.log("[3/5] A card tap pays the kader in USDC");
  const trust = await submitOperation(server, kaderKeys, Operation.changeTrust({ asset: USDC }), { soroban: false });
  const adminProgram = await careProgramClient(programId, admin);
  const registered = await signAndSubmit(await adminProgram.register_kader({ kader }), adminProgram.spec);
  console.log(`    kader     ${kader} (USDC trustline tx ${trust.hash}, registered tx ${registered.hash})`);
  await refreshRateIfOlder(await oracleClient(deployment.fxOracle.contractId, operator), POLICY.maxPriceAge / 2);
  const card = new SoftwareAuthenticator();
  const patient = randomBytes(32);
  const enrolled = await signAndSubmit(
    await adminProgram.enroll({ patient, pubkey: Buffer.from(card.publicKey), cred_id: Buffer.from(card.credentialId) }),
    adminProgram.spec,
  );
  const relayProgram = await careProgramClient(programId, relayer);
  const { beacon } = await ensureBeacon(await careProgramClient(programId, operator));
  const visit = { patient, kader, service: SERVICE_TB_VISIT, nonce: randomBytes(16), beacon };
  const tap = card.getAssertion({ rpId: deployment.rpId, origin: deployment.origin, challenge: (await relayProgram.challenge({ visit })).result });
  const usdcToken = await tokenClient(CCTP.stellar.usdc);
  const balance = async () => (await usdcToken.balance({ id: kader })).result;
  const before = await balance();
  const total = (await relayProgram.quote()).result.unwrap();
  const paid = await signAndSubmit(
    await relayProgram.record_visit({
      visit,
      auth_data: Buffer.from(tap.authenticatorData),
      client_data_json: Buffer.from(tap.clientDataJSON),
      sig: Buffer.from(derToCompactLowS(tap.signatureDer)),
    }),
    relayProgram.spec,
  );
  const earned = (await balance()) - before;
  const { upfront } = splitPayout(total, POLICY.upfrontBps);
  console.log(`    visit     tx ${paid.hash}`);
  check("a card tap pays the kader in USDC", earned === upfront, `+${amount(earned)} USDC (70% of ${amount(total)} USDC)`);
  record.visit = { enrollTx: enrolled.hash, visitTx: paid.hash, earned: earned.toString() };
  save();

  console.log(`[4/5] SEP-10 sign-in and SEP-24 withdrawal at ${TEST_ANCHOR_DOMAIN}`);
  const anchor = await anchorFromToml(TEST_ANCHOR_DOMAIN);
  const token = await signIn(anchor, kaderKeys);
  check("the anchor accepts the kader's SEP-10 signature", token.length > 0, `signed the challenge from ${anchor.signingKey}`);
  // The test anchor takes at most 4 decimals; withdraw the payment rounded down to cents.
  const withdrawStroops = earned - (earned % 100_000n);
  const withdrawAmount = amount(withdrawStroops);
  const started = await startWithdrawal(anchor, token, { asset: USDC, account: kader, amount: withdrawAmount });
  console.log(`    withdrawal ${started.id}`);
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.goto(started.url, { waitUntil: "networkidle" });
    await page.fill("#amount", withdrawAmount);
    for (const [field, value] of Object.entries(BANK_DETAILS)) await page.fill(`#${field}`, value);
    await page.getByRole("button", { name: "Submit" }).click();
    await page.getByText(/pending_user_transfer_start|error/).first().waitFor({ timeout: 30_000 });
  } finally {
    await browser.close();
  }
  console.log(`    form      ${withdrawAmount} USDC, fictional bank details, filled in headless Chromium`);
  const waiting = await waitForStatus(anchor, token, started.id, ["pending_user_transfer_start"], { timeoutMs: 60_000 });
  check(
    "the anchor asks the kader to send the USDC",
    waiting.status === "pending_user_transfer_start" && waiting.amount_in !== undefined && Number(waiting.amount_in) === Number(withdrawAmount),
    `${waiting.status}: ${waiting.amount_in} USDC to ${waiting.withdraw_anchor_account}, memo ${waiting.withdraw_memo_type} ${waiting.withdraw_memo}`,
  );

  console.log("[5/5] The kader pays the anchor");
  const payment = await payAnchor(server, kaderKeys, USDC, waiting);
  console.log(`    payment   tx ${payment.hash}`);
  const statuses: string[] = [];
  const done = await waitForStatus(anchor, token, started.id, ["completed"], {
    timeoutMs: 5 * 60_000,
    onStatus: (s) => {
      statuses.push(s);
      console.log(`    status    ${s}`);
    },
  });
  const fee = done.fee_details?.total ?? done.amount_fee ?? "0";
  check(
    "the anchor completes the withdrawal for that payment",
    done.status === "completed" && done.stellar_transaction_id === payment.hash,
    `${done.status}, ${done.amount_out} ${done.amount_out_asset?.replace("iso4217:", "") ?? ""} out, fee ${fee} USDC (simulated payout)`,
  );
  record.withdrawal = {
    anchorTransactionId: started.id,
    amountIn: done.amount_in,
    amountOut: done.amount_out,
    amountOutAsset: done.amount_out_asset,
    fee,
    anchorAccount: waiting.withdraw_anchor_account,
    paymentTx: payment.hash,
    statuses,
    completedAt: done.completed_at,
  };
  save();

  console.log("\n== Summary ==");
  console.log(`  program        ${explorerContract(programId)}`);
  console.log(`  paid visit     ${explorerTx(paid.hash)}`);
  console.log(`  to the anchor  ${explorerTx(payment.hash)}`);
  console.log(`  Public values written to ${RECORD_PATH.slice(ROOT.length)}.`);
  if (failures > 0) {
    console.log(`\nOFFRAMP FAILED (${failures} check(s))`);
    process.exit(1);
  }
  console.log("\nOFFRAMP PASSED");
}

main().catch((err: unknown) => {
  console.error(`\nOFFRAMP FAILED: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
