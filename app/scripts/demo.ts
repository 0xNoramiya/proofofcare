// `make demo`: the whole flow, headless, against a fresh testnet deployment.
// Software authenticators stand in for the patients' cards; no hardware needed.
//
//  1. setup (fresh keys and contracts)
//  2. rupiah tariff: the program's quote is Rp 50.000 at the rate posted to fx_oracle
//  3. enroll a patient; swap the second kader in after signing: expect BadClientData
//  4. visit: the kader gets the upfront share at once, the rest is held
//  5. replay the same payload: expect NonceUsed (and submit it on-chain for a failed tx hash)
//  6. a made-up beacon fails with BadBeacon; a second visit today fails with DailyLimit
//  7. audit lottery: more patients until two visits are drawn for audit and one is not;
//     pass one audit with a fresh card tap, let one expire, settle the unaudited one
//  8. clinician attests an outcome: bonus paid once
//  9. caregiver delegation (CAP-71): a patient account pays a visit on a caregiver's
//     card tap, refuses a stranger's card, a caregiver's tap passes its audit, and the
//     patient's outcome pays the bonus
// 10. per-grant deposit addresses (Protocol 30 muxed contract addresses): a donor
//     pays two grants' W addresses; the program is credited and the token's events
//     carry each grant ID
// 11. the program's admin is an OpenZeppelin smart account: every enrollment above
//     was signed by the enrollment desk key, which is refused for anything but
//     enroll and enroll_account, and for the default rule; a rule the holder
//     removes stops working
// 12. the holder revokes a lost card, the desk enrolls a replacement under the same
//     handle, and a removed kader can no longer be paid
// 13. the donor cannot withdraw before the program's end date; from a program that
//     has ended, the unspent funds go back to the donor
// 14. the same contract reads Reflector's testnet FX feed (EUR)
// 15. if `make relayer` ran: a visit whose fee an OpenZeppelin Relayer pays (fee bump)
// Exits non-zero if any expectation failed.
import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { Asset, Keypair, Operation, contract } from "@stellar/stellar-sdk";
import { depositToGrant, grantAddress, grantDeposits, totalsByGrant } from "../src/grants.ts";
import { ozRelayerFromFile, submitSponsored } from "../src/ozrelayer.ts";
import {
  DEFAULT_RULE,
  accountSpec,
  addAllowlistRule,
  callAsAccount,
  ed25519Signer,
} from "../src/smartaccount.ts";
import type { Ed25519Signer } from "smart-account-kit";
import {
  ALLOWLIST_WASM_PATH,
  PATIENT_ACCOUNT_WASM_PATH,
  WASM_PATH,
  keypairFromEnv,
  writeDeployment,
  type DemoRecord,
} from "../src/config.ts";
import {
  deployCardAccount,
  deployPatientAccount,
  prepareDelegated,
  submitDelegated,
  type CardSignature,
  type DelegatedCall,
} from "../src/delegation.ts";
import {
  TxError,
  careProgramClient,
  decodeError,
  TESTNET,
  assertSimulated,
  explorerContract,
  explorerTx,
  fiatAsset,
  friendbot,
  oracleClient,
  resendWithoutSimulation,
  rpcServer,
  signAndSubmit,
  simulationError,
  submit,
  submitOperation,
  tokenClient,
  visitDrawnForAudit,
  type CareProgram,
  type PaidVisit,
  type Visit,
} from "../src/stellar.ts";
import { ensureBeacon, postRate } from "../src/operator.ts";
import { SoftwareAuthenticator, derToCompactLowS, toHex } from "../src/webauthn.ts";
import {
  OUTCOME_CURED,
  POLICY,
  REFLECTOR_FX_TESTNET,
  SERVICE_TB_VISIT,
  fiatToToken,
  formatRupiah,
  formatTusd,
  rupiahPrice,
  splitPayout,
} from "../src/program.ts";
import { deployContract, policyArg, runSetup } from "./setup.ts";

type Outcome = "PASS" | "FAIL" | "SKIP";
interface Check {
  name: string;
  outcome: Outcome;
  detail: string;
}

const checks: Check[] = [];
function expectThat(name: string, pass: boolean, detail: string): void {
  record(name, pass ? "PASS" : "FAIL", detail);
}
function record(name: string, outcome: Outcome, detail: string): void {
  checks.push({ name, outcome, detail });
  console.log(`    ${outcome}  ${name}: ${detail}`);
}
const errText = (e: { name: string; code?: number; detail?: string } | undefined) => {
  if (!e) return "simulation succeeded";
  // A network failure has no contract error name, so its own text is the only clue.
  if (e.name === "Unknown") return `Unknown: ${e.detail?.replace(/\s+/g, " ").slice(0, 300)}`;
  return `${e.name}${e.code === undefined ? "" : ` (#${e.code})`}`;
};
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
/** Decodes an error against a given contract's error names. */
const decodeWith = (err: unknown, spec: contract.Spec) =>
  decodeError(err instanceof TxError && err.decoded ? err.decoded.detail : err, spec);

type RecordVisitArgs = Parameters<CareProgram["record_visit"]>[0];
type Program = Awaited<ReturnType<typeof careProgramClient>>;

interface Card {
  patient: Buffer;
  card: SoftwareAuthenticator;
}

async function main(): Promise<void> {
  console.log("== Proof of Care demo: fresh deployment on Stellar testnet ==\n");
  const deployment = await runSetup((line) => console.log(line));
  const { rpId, origin } = deployment;
  const { kader, kader2, auditor: auditorId, clinician: clinicianId } = deployment.accounts;
  const programId = deployment.careProgram.contractId;
  const server = rpcServer();

  const admin = keypairFromEnv("ADMIN_SECRET");
  const relayer = keypairFromEnv("RELAYER_SECRET");
  const relayProgram = await careProgramClient(programId, relayer);
  const operatorProgram = await careProgramClient(programId, keypairFromEnv("OPERATOR_SECRET"));
  const auditorProgram = await careProgramClient(programId, keypairFromEnv("AUDITOR_SECRET"));
  const clinicianProgram = await careProgramClient(programId, keypairFromEnv("CLINICIAN_SECRET"));
  const spec = relayProgram.spec;
  const token = await tokenClient(deployment.token.contractId);
  const balanceOf = async (id: string) => (await token.balance({ id })).result;

  // The program's admin is a smart account. Enrollments are signed by the
  // enrollment desk key under its rule; the relayer submits them.
  const adminAccount = deployment.adminAccount;
  const holder = ed25519Signer(admin);
  const desk = ed25519Signer(keypairFromEnv("ENROLLER_SECRET"));
  const asAdmin = async (signers: Ed25519Signer[], rule: number, method: string, args: Record<string, unknown>) =>
    submit(
      server,
      await callAsAccount(
        server,
        relayer,
        { contractId: programId, method, args: spec.funcArgsToScVals(method, args) },
        adminAccount.contractId,
        signers,
        [rule],
      ),
    );
  const atDesk = (method: "enroll" | "enroll_account", args: Record<string, unknown>) =>
    asAdmin([desk], adminAccount.enrollmentDesk.ruleId, method, args);
  const enrollArgs = (patient: Buffer, card: SoftwareAuthenticator) => ({
    patient,
    pubkey: Buffer.from(card.publicKey),
    cred_id: Buffer.from(card.credentialId),
  });

  const enroll = async (): Promise<Card & { tx: string }> => {
    const card = new SoftwareAuthenticator();
    const patient = randomBytes(32);
    const { hash } = await atDesk("enroll", enrollArgs(patient, card));
    return { patient, card, tx: hash };
  };
  const newVisit = async (patient: Buffer, to = kader): Promise<Visit> => ({
    patient,
    kader: to,
    service: SERVICE_TB_VISIT,
    nonce: randomBytes(16),
    beacon: (await ensureBeacon(operatorProgram)).beacon,
  });
  const signVisit = async (c: Card, visit: Visit, program: Program = relayProgram): Promise<RecordVisitArgs> => {
    const challenge = (await program.challenge({ visit })).result;
    const a = c.card.getAssertion({ rpId, origin, challenge });
    return {
      visit,
      auth_data: Buffer.from(a.authenticatorData),
      client_data_json: Buffer.from(a.clientDataJSON),
      sig: Buffer.from(derToCompactLowS(a.signatureDer)),
    };
  };

  // ------------------------------------------------------------ rupiah tariff
  console.log("\n[demo 1/13] Rupiah tariff, converted by the fx_oracle");
  const rate = deployment.fxOracle.rate;
  const price = BigInt(rate.price);
  const quote = (await relayProgram.quote()).result.unwrap();
  const expectedTotal = fiatToToken(POLICY.tariffFiat, price);
  const { upfront: expectedUpfront, held: expectedHeld } = splitPayout(expectedTotal);
  console.log(`    rate     1 USD = ${rate.usdIdr} IDR (${rate.source}, ${rate.date})`);
  expectThat(
    "quote converts the rupiah tariff at the posted rate",
    quote === expectedTotal,
    `${formatRupiah(POLICY.tariffFiat)} = ${formatTusd(quote)}`,
  );

  // A wrong rate from the operator: Rp 50.000 would be 10 TUSD, above the cap.
  const operatorOracle = await oracleClient(deployment.fxOracle.contractId, keypairFromEnv("OPERATOR_SECRET"));
  const wrongRate = { usdIdr: 5_000, date: rate.date, source: "deliberately wrong", price: rupiahPrice(5_000) };
  const wrongRateTx = await postRate(operatorOracle, wrongRate);
  console.log(`    operator posts 1 USD = 5000 IDR  tx ${wrongRateTx}`);
  const capError = simulationError(await relayProgram.quote(), spec);
  expectThat(
    "a price that would pay above the cap is refused",
    capError?.name === "PriceOutOfBounds",
    `${errText(capError)} (cap ${formatTusd(POLICY.maxVisitPayout)} per visit)`,
  );
  const restoredRateTx = await postRate(operatorOracle, { ...rate, price });
  console.log(`    operator restores 1 USD = ${rate.usdIdr} IDR  tx ${restoredRateTx}`);

  // --------------------------------------------------------- enroll and swap
  console.log("\n[demo 2/13] Enrolling a software-authenticator patient card");
  const a = await enroll();
  console.log(`    patient  ${toHex(a.patient)} (random pseudonymous handle)`);
  console.log(`    tx ${a.tx}`);

  console.log("\n[demo 3/13] Swapping in the second registered kader after the card signed");
  const signedForKader = await signVisit(a, await newVisit(a.patient));
  const swapped = await relayProgram.record_visit({
    ...signedForKader,
    visit: { ...signedForKader.visit, kader: kader2 },
  });
  const swapError = simulationError(swapped, spec);
  expectThat("swapped kader is rejected", swapError?.name === "BadClientData", errText(swapError));
  expectThat("second kader received nothing", (await balanceOf(kader2)) === 0n, formatTusd(await balanceOf(kader2)));

  // -------------------------------------------------------------- visit, split
  console.log("\n[demo 4/13] Visit: challenge with today's beacon, card signs, relayer submits");
  const payload = await signVisit(a, await newVisit(a.patient));
  const before = await balanceOf(kader);
  const reservedBefore = (await relayProgram.reserved()).result;
  const visitTx = await relayProgram.record_visit(payload);
  const paid = await signAndSubmit(visitTx, spec);
  const paidVisit: PaidVisit = paid.result.unwrap();
  const drawnA = visitDrawnForAudit(paid.events, programId);
  const after = await balanceOf(kader);
  console.log(`    tx ${paid.hash}`);
  console.log(`    ${explorerTx(paid.hash)}`);
  console.log(`    kader balance ${formatTusd(before)} -> ${formatTusd(after)}`);
  console.log(`    drawn for audit: ${drawnA ? "yes" : "no"} (from the VisitPaid event)`);
  expectThat(
    "visit pays the upfront share at once",
    after - before === expectedUpfront && paidVisit.upfront === expectedUpfront,
    `+${formatTusd(after - before)} (${POLICY.upfrontBps / 100}% of ${formatTusd(expectedTotal)})`,
  );
  expectThat(
    "the rest is held in the program",
    paidVisit.held === expectedHeld && (await relayProgram.reserved()).result - reservedBefore === expectedHeld,
    `${formatTusd(paidVisit.held)} reserved until the audit window ends`,
  );
  expectThat(
    "nonce is marked used",
    (await relayProgram.is_used({ nonce: payload.visit.nonce })).result === true,
    `is_used(${toHex(payload.visit.nonce)})`,
  );

  // ------------------------------------------------------------------ replay
  console.log("\n[demo 5/13] Replaying the same signed payload");
  const replay = await relayProgram.record_visit(payload);
  const replayError = simulationError(replay, spec);
  expectThat("replay is rejected in simulation", replayError?.name === "NonceUsed", errText(replayError));
  let replayRejectedTx: string | undefined;
  if (visitTx.built) {
    const failed = await resendWithoutSimulation(relayer, visitTx.built);
    replayRejectedTx = failed.hash;
    const onChain = failed.decoded ? decodeError(failed.decoded.detail, spec) : undefined;
    console.log(`    failed tx ${failed.hash}`);
    console.log(`    ${explorerTx(failed.hash!)}`);
    // The RPC returns diagnostic events for failed transactions, so the
    // rejection reason is read from the chain, not assumed.
    expectThat(
      "replay submitted on-chain fails with NonceUsed",
      onChain?.name === "NonceUsed",
      onChain ? `txFailed, ${errText(onChain)} in diagnostic events` : failed.message,
    );
  }
  expectThat("kader was paid only once", (await balanceOf(kader)) === after, formatTusd(await balanceOf(kader)));

  // ------------------------------------------------------ beacon, daily limit
  console.log("\n[demo 6/13] Daily beacon and one paid visit per patient per day");
  const b = await enroll();
  const madeUp = await signVisit(b, { ...(await newVisit(b.patient)), beacon: randomBytes(32) });
  const beaconError = simulationError(await relayProgram.record_visit(madeUp), spec);
  expectThat(
    "a visit without today's beacon is rejected",
    beaconError?.name === "BadBeacon",
    `${errText(beaconError)}: a card cannot sign visits ahead of the day`,
  );
  const again = await signVisit(a, await newVisit(a.patient));
  const dailyError = simulationError(await relayProgram.record_visit(again), spec);
  expectThat(
    "a second visit for the same patient today is rejected",
    dailyError?.name === "DailyLimit",
    errText(dailyError),
  );

  // ------------------------------------------------------------ audit lottery
  console.log("\n[demo 7/13] Audit lottery, possession check and settlement");
  const draws: Array<{ card: Card; nonce: Buffer; held: bigint; tx: string; audit: boolean }> = [
    { card: a, nonce: payload.visit.nonce, held: paidVisit.held, tx: paid.hash, audit: drawnA },
  ];
  const lotteryPatients = [b];
  const enough = () =>
    draws.filter((d) => d.audit).length >= 2 && draws.some((d) => !d.audit);
  for (let i = 0; !enough() && i < 12; i++) {
    const c = lotteryPatients.shift() ?? (await enroll());
    const args = await signVisit(c, await newVisit(c.patient));
    const out = await signAndSubmit(await relayProgram.record_visit(args), spec);
    const audit = visitDrawnForAudit(out.events, programId);
    draws.push({ card: c, nonce: args.visit.nonce, held: out.result.unwrap().held, tx: out.hash, audit });
    console.log(`    visit ${draws.length}: ${audit ? "drawn for audit" : "not drawn"}  tx ${out.hash}`);
  }
  const audited = draws.filter((d) => d.audit);
  const unaudited = draws.filter((d) => !d.audit);
  const rateText = `${audited.length} of ${draws.length} drawn at ${POLICY.auditRateBps / 100}%`;
  expectThat("the lottery draws some visits for audit and not others", enough(), rateText);

  let auditPassedTx: string | undefined;
  let auditExpiredTx: string | undefined;
  let heldReleasedTx: string | undefined;
  if (enough()) {
    const [toPass, toExpire] = audited as [(typeof audited)[0], (typeof audited)[0]];
    const toRelease = unaudited[0]!;

    const early = simulationError(await relayProgram.settle({ visit_nonce: toRelease.nonce }), spec);
    expectThat("held share cannot be settled before the window ends", early?.name === "NotSettleable", errText(early));

    // The auditor meets the patient, who taps the same card again over a
    // challenge naming this visit and this auditor.
    const auditChallenge = (await auditorProgram.audit_challenge({ visit_nonce: toPass.nonce, auditor: auditorId }))
      .result;
    const tap = toPass.card.card.getAssertion({ rpId, origin, challenge: auditChallenge });
    const kaderBeforeAudit = await balanceOf(kader);
    const passed = await signAndSubmit(
      await auditorProgram.pass_audit({
        visit_nonce: toPass.nonce,
        auditor: auditorId,
        auth_data: Buffer.from(tap.authenticatorData),
        client_data_json: Buffer.from(tap.clientDataJSON),
        sig: Buffer.from(derToCompactLowS(tap.signatureDer)),
      }),
      spec,
    );
    auditPassedTx = passed.hash;
    console.log(`    audit passed tx ${passed.hash}`);
    expectThat(
      "a passed possession check releases the held share",
      (await balanceOf(kader)) - kaderBeforeAudit === toPass.held,
      `+${formatTusd(toPass.held)}`,
    );

    console.log(`    waiting for the ${POLICY.auditWindow} s audit window of the other visits to end`);
    const deadline = Date.now() + (POLICY.auditWindow + 180) * 1000;
    for (;;) {
      const [x, y] = await Promise.all([
        relayProgram.settle({ visit_nonce: toExpire.nonce }),
        relayProgram.settle({ visit_nonce: toRelease.nonce }),
      ]);
      if (!simulationError(x, spec) && !simulationError(y, spec)) break;
      if (Date.now() > deadline) throw new Error("audit window did not end in time");
      await sleep(10_000);
    }
    const kaderBeforeSettle = await balanceOf(kader);
    const reservedBeforeSettle = (await relayProgram.reserved()).result;
    const expired = await signAndSubmit(await relayProgram.settle({ visit_nonce: toExpire.nonce }), spec);
    auditExpiredTx = expired.hash;
    console.log(`    expired audit settled tx ${expired.hash}`);
    expectThat(
      "an audit nobody passed returns the held share to the program",
      expired.result.unwrap().tag === "Failed" &&
        (await balanceOf(kader)) === kaderBeforeSettle &&
        reservedBeforeSettle - (await relayProgram.reserved()).result === toExpire.held,
      `Failed, ${formatTusd(toExpire.held)} unreserved, kader +0`,
    );
    const released = await signAndSubmit(await relayProgram.settle({ visit_nonce: toRelease.nonce }), spec);
    heldReleasedTx = released.hash;
    console.log(`    held share settled tx ${released.hash}`);
    expectThat(
      "anyone can settle an unaudited visit after the window",
      released.result.unwrap().tag === "Released" && (await balanceOf(kader)) - kaderBeforeSettle === toRelease.held,
      `Released, kader +${formatTusd(toRelease.held)} (relayer submitted it)`,
    );
  }

  // ------------------------------------------------------------ outcome bonus
  console.log("\n[demo 8/13] Clinician attests a treatment outcome");
  const expectedBonus = fiatToToken(POLICY.bonusFiat, price);
  const kaderBeforeBonus = await balanceOf(kader);
  const bonus = await signAndSubmit(
    await clinicianProgram.attest_outcome({
      clinician: clinicianId,
      patient: a.patient,
      kader,
      outcome: OUTCOME_CURED,
    }),
    spec,
  );
  console.log(`    tx ${bonus.hash}`);
  expectThat(
    "outcome bonus is paid to the kader who made the visits",
    (await balanceOf(kader)) - kaderBeforeBonus === expectedBonus,
    `${formatRupiah(POLICY.bonusFiat)} = +${formatTusd(expectedBonus)}`,
  );
  const twice = simulationError(
    await clinicianProgram.attest_outcome({ clinician: clinicianId, patient: a.patient, kader, outcome: OUTCOME_CURED }),
    spec,
  );
  expectThat("the bonus is paid once per patient", twice?.name === "BonusAlreadyPaid", errText(twice));
  const notEligible = simulationError(
    await clinicianProgram.attest_outcome({
      clinician: clinicianId,
      patient: b.patient,
      kader: kader2,
      outcome: OUTCOME_CURED,
    }),
    spec,
  );
  expectThat(
    "a kader without paid visits for the patient gets no bonus",
    notEligible?.name === "NotEligible",
    errText(notEligible),
  );

  // ---------------------------------------------------- caregiver delegation
  console.log("\n[demo 9/13] Caregiver delegation: a patient account authorizes through a caregiver's card");
  const rpIdHash = createHash("sha256").update(rpId).digest();
  const auditorKeys = keypairFromEnv("AUDITOR_SECRET");
  const patientAccountSpec = contract.Spec.fromWasm(readFileSync(PATIENT_ACCOUNT_WASM_PATH));
  const newCardAccount = async (card: SoftwareAuthenticator) =>
    deployCardAccount(server, admin, deployment.accountWasm.cardAccount, {
      rpIdHash,
      publicKey: card.publicKey,
      credentialId: card.credentialId,
    });
  const tapWith =
    (card: SoftwareAuthenticator) =>
    async (challenge: Uint8Array): Promise<CardSignature> => {
      const tap = card.getAssertion({ rpId, origin, challenge });
      return {
        authenticatorData: tap.authenticatorData,
        clientDataJSON: tap.clientDataJSON,
        signature: derToCompactLowS(tap.signatureDer),
      };
    };
  const caregiverCard = new SoftwareAuthenticator();
  const caregiver = await newCardAccount(caregiverCard);
  console.log(`    caregiver card account  ${caregiver.contractId}  tx ${caregiver.hash}`);
  const strangerCard = new SoftwareAuthenticator();
  const stranger = await newCardAccount(strangerCard);
  console.log(`    unregistered card       ${stranger.contractId}  tx ${stranger.hash}`);
  const newDelegatedPatient = async () => {
    const account = await deployPatientAccount(server, admin, deployment.accountWasm.patientAccount, {
      admin: adminAccount.contractId,
      program: programId,
      caregivers: [caregiver.contractId],
    });
    const handle = randomBytes(32);
    const enrolled = await atDesk("enroll_account", { patient: handle, account: account.contractId });
    return { handle, account: account.contractId, deployTx: account.hash, enrollTx: enrolled.hash };
  };
  const visitCall = (patient: { handle: Buffer; account: string }, visit: Visit): Omit<DelegatedCall, "caregiver" | "tap"> => ({
    program: programId,
    method: "record_visit_for",
    args: spec.funcArgsToScVals("record_visit_for", { visit }),
    account: patient.account,
  });
  const d = await newDelegatedPatient();
  console.log(`    patient account         ${d.account}  tx ${d.deployTx}`);
  console.log(`    enrolled with account   tx ${d.enrollTx}`);

  let strangerError: ReturnType<typeof decodeError> | undefined;
  try {
    await prepareDelegated(server, relayer, {
      ...visitCall(d, await newVisit(d.handle)),
      caregiver: stranger.contractId,
      tap: tapWith(strangerCard),
    });
  } catch (err) {
    strangerError = decodeWith(err, patientAccountSpec);
  }
  expectThat(
    "a card that is not one of the patient's caregivers is refused",
    strangerError?.name === "UnknownDelegate",
    errText(strangerError),
  );

  const dVisit = await newVisit(d.handle);
  const beforeDelegated = await balanceOf(kader);
  const delegated = await submitDelegated(server, relayer, {
    ...visitCall(d, dVisit),
    caregiver: caregiver.contractId,
    tap: tapWith(caregiverCard),
  });
  const afterDelegated = await balanceOf(kader);
  console.log(`    tx ${delegated.hash}`);
  console.log(`    ${explorerTx(delegated.hash)}`);
  expectThat(
    "a registered caregiver's card tap pays the visit",
    afterDelegated - beforeDelegated === expectedUpfront,
    `+${formatTusd(afterDelegated - beforeDelegated)} (the same split as a card tap)`,
  );

  const delegatedReplay = await resendWithoutSimulation(relayer, delegated.prepared);
  const delegatedReplayError = delegatedReplay.decoded ? decodeError(delegatedReplay.decoded.detail, spec) : undefined;
  console.log(`    failed replay tx ${delegatedReplay.hash}`);
  expectThat(
    "the delegated visit submitted again fails on-chain",
    delegatedReplayError?.name === "NonceUsed",
    delegatedReplayError ? `txFailed, ${errText(delegatedReplayError)}` : delegatedReplay.message,
  );

  // The audit lottery applies to delegated visits too. A visit drawn for audit
  // is released by a second caregiver tap together with the auditor.
  const firstDraw = visitDrawnForAudit(delegated.events, programId);
  const delegatedDraws = [{ patient: d, nonce: dVisit.nonce, tx: delegated.hash, audit: firstDraw }];
  console.log(`    visit 1: ${firstDraw ? "drawn for audit" : "not drawn"}`);
  for (let i = 0; !delegatedDraws.some((x) => x.audit) && i < 3; i++) {
    const p = await newDelegatedPatient();
    const visit = await newVisit(p.handle);
    const out = await submitDelegated(server, relayer, {
      ...visitCall(p, visit),
      caregiver: caregiver.contractId,
      tap: tapWith(caregiverCard),
    });
    const audit = visitDrawnForAudit(out.events, programId);
    delegatedDraws.push({ patient: p, nonce: visit.nonce, tx: out.hash, audit });
    console.log(`    visit ${delegatedDraws.length}: ${audit ? "drawn for audit" : "not drawn"}  tx ${out.hash}`);
  }
  const drawnDelegated = delegatedDraws.find((x) => x.audit);
  let delegatedAuditTx: string | undefined;
  if (drawnDelegated) {
    const kaderBeforeAudit = await balanceOf(kader);
    const audit = await submitDelegated(server, relayer, {
      program: programId,
      method: "pass_audit_for",
      args: spec.funcArgsToScVals("pass_audit_for", { visit_nonce: drawnDelegated.nonce, auditor: auditorId }),
      account: drawnDelegated.patient.account,
      caregiver: caregiver.contractId,
      tap: tapWith(caregiverCard),
      cosigners: [auditorKeys],
    });
    delegatedAuditTx = audit.hash;
    const status = (await relayProgram.get_payout({ visit_nonce: drawnDelegated.nonce })).result?.status.tag;
    console.log(`    audit tx ${audit.hash}`);
    expectThat(
      "a caregiver's tap with the auditor passes the possession check",
      status === "Released" && (await balanceOf(kader)) - kaderBeforeAudit === expectedHeld,
      `${status}, kader +${formatTusd((await balanceOf(kader)) - kaderBeforeAudit)}`,
    );
  } else {
    record(
      "a caregiver's tap with the auditor passes the possession check",
      "SKIP",
      `none of ${delegatedDraws.length} delegated visits was drawn for audit`,
    );
  }

  const kaderBeforeDelegatedBonus = await balanceOf(kader);
  const delegatedBonus = await signAndSubmit(
    await clinicianProgram.attest_outcome({ clinician: clinicianId, patient: d.handle, kader, outcome: OUTCOME_CURED }),
    spec,
  );
  console.log(`    outcome tx ${delegatedBonus.hash}`);
  const delegatedBonusPaid = (await balanceOf(kader)) - kaderBeforeDelegatedBonus;
  expectThat(
    "a patient enrolled through a caregiver earns the kader the outcome bonus too",
    delegatedBonusPaid === expectedBonus,
    `+${formatTusd(delegatedBonusPaid)}`,
  );

  // ------------------------------------------------- per-grant deposit addresses
  console.log("\n[demo 10/13] Per-grant deposit addresses: the program's address with a grant ID (W...)");
  const donor = keypairFromEnv("DONOR_SECRET");
  const issuerToken = await tokenClient(deployment.token.contractId, keypairFromEnv("ISSUER_SECRET"));
  const donorFunding = 150_000_000n;
  await signAndSubmit(await issuerToken.mint({ to: donor.publicKey(), amount: donorFunding }));
  console.log(`    donor     ${donor.publicKey()} (holds ${formatTusd(donorFunding)})`);
  const grants = [
    { id: 1n, amount: 60_000_000n },
    { id: 2n, amount: 40_000_000n },
  ].map((g) => ({ ...g, address: grantAddress(programId, g.id) }));
  const programBefore = await balanceOf(programId);
  const depositTxs: string[] = [];
  let firstLedger = 0;
  for (const g of grants) {
    const out = await depositToGrant(server, donor, deployment.token.contractId, g.address, g.amount);
    depositTxs.push(out.hash);
    firstLedger ||= out.ledger;
    console.log(`    grant ${g.id}   ${g.address}`);
    console.log(`              +${formatTusd(g.amount)}  tx ${out.hash}`);
  }
  const programAfter = await balanceOf(programId);
  expectThat(
    "a deposit to a grant's address credits the program itself",
    programAfter - programBefore === grants.reduce((sum, g) => sum + g.amount, 0n),
    `program +${formatTusd(programAfter - programBefore)}`,
  );
  const deposits = await grantDeposits(server, deployment.token.contractId, programId, firstLedger);
  const totals = totalsByGrant(deposits.filter((x) => depositTxs.includes(x.txHash)));
  expectThat(
    "each deposit carries its grant ID in the token's transfer event",
    grants.every((g) => totals.get(g.id) === g.amount) && totals.size === grants.length,
    grants.map((g) => `grant ${g.id}: ${formatTusd(totals.get(g.id) ?? 0n)}`).join(", "),
  );

  // ------------------------------------------- admin smart account, context rules
  console.log("\n[demo 11/13] The program's admin: an OpenZeppelin smart account with context rules");
  const desking = adminAccount.enrollmentDesk;
  console.log(`    admin     ${adminAccount.contractId} (Smart Account Kit's build ${adminAccount.wasmHash.slice(0, 8)}…)`);
  console.log(`    rule 0    default: the admin key ${adminAccount.holder}`);
  console.log(`    rule ${desking.ruleId}    ${desking.name}: ${desking.signer}, ${desking.functions.join(", ")}, until ledger ${desking.validUntilLedger}`);
  const programAdmin = (await relayProgram.config()).result.admin;
  expectThat(
    "the program's admin is the smart account, and every enrollment above was signed by the desk key",
    programAdmin === adminAccount.contractId,
    `config().admin ${programAdmin}`,
  );
  const allowlistSpec = contract.Spec.fromWasm(readFileSync(ALLOWLIST_WASM_PATH));
  const smartAccountSpec = await accountSpec(server);
  const newKader = Keypair.random().publicKey();
  const deskFunctionError = await asAdmin([desk], desking.ruleId, "register_kader", { kader: newKader }).then(
    () => undefined,
    (err: unknown) => decodeWith(err, allowlistSpec),
  );
  expectThat(
    "the desk key cannot register a kader: the function_allowlist policy refuses it",
    deskFunctionError?.name === "FunctionNotAllowed",
    errText(deskFunctionError),
  );
  const deskDefaultError = await asAdmin([desk], DEFAULT_RULE, "register_kader", { kader: newKader }).then(
    () => undefined,
    (err: unknown) => decodeWith(err, smartAccountSpec),
  );
  expectThat(
    "the desk key cannot sign under the default rule: the account refuses it",
    deskDefaultError?.code === 3002,
    errText(deskDefaultError),
  );
  // A second key for a visiting team: added by the holder, used, then removed.
  const team = ed25519Signer(Keypair.random());
  const teamRule = await addAllowlistRule(
    server,
    relayer,
    adminAccount.contractId,
    [holder],
    {
      name: "Visiting team",
      contract: programId,
      functions: ["enroll"],
      validUntil: (await server.getLatestLedger()).sequence + 17_280,
      signers: [team],
      policy: desking.policy.contractId,
    },
    (tx) => submit(server, tx),
  );
  console.log(`    rule ${teamRule.ruleId}    Visiting team: added by the admin key, enroll only, for a day  tx ${teamRule.tx}`);
  const teamEnroll = await asAdmin([team], teamRule.ruleId, "enroll", enrollArgs(randomBytes(32), new SoftwareAuthenticator()));
  console.log(`    enrolled under rule ${teamRule.ruleId}  tx ${teamEnroll.hash}`);
  const removeRule = await submit(
    server,
    await callAsAccount(
      server,
      relayer,
      {
        contractId: adminAccount.contractId,
        method: "remove_context_rule",
        args: smartAccountSpec.funcArgsToScVals("remove_context_rule", { context_rule_id: teamRule.ruleId }),
      },
      adminAccount.contractId,
      [holder],
      [DEFAULT_RULE],
    ),
  );
  console.log(`    rule ${teamRule.ruleId} removed by the admin key  tx ${removeRule.hash}`);
  const removedRuleError = await asAdmin([team], teamRule.ruleId, "enroll", enrollArgs(randomBytes(32), new SoftwareAuthenticator())).then(
    () => undefined,
    (err: unknown) => decodeWith(err, smartAccountSpec),
  );
  expectThat(
    "a rule the admin key removes stops working: its key enrolled before, and is refused after",
    removedRuleError?.code === 3000,
    `enrolled, then ${errText(removedRuleError)}`,
  );

  // ------------------------------------------------- lost cards, departed staff
  console.log("\n[demo 12/13] A lost card is revoked and replaced; a kader leaves the program");
  // The program of step 13 ends a minute from now, while this step runs.
  const endingAt = Math.floor(Date.now() / 1000) + 60;
  const programWasm = readFileSync(WASM_PATH);
  const programWasmHash = Buffer.from(deployment.careProgram.wasmHash, "hex");
  const ending = await deployContract(server, admin, programWasm, programWasmHash, {
    admin: admin.publicKey(),
    operator: admin.publicKey(),
    token: deployment.token.contractId,
    oracle: deployment.fxOracle.contractId,
    rp_id_hash: Buffer.from(deployment.careProgram.rpIdHash, "hex"),
    policy: policyArg({ donor: donor.publicKey(), endsAt: endingAt }),
  });
  const asHolder = (method: string, args: Record<string, unknown>) => asAdmin([holder], DEFAULT_RULE, method, args);
  const lost = await enroll();
  const lostVisit = await signVisit(lost, await newVisit(lost.patient));
  const revoke = await asHolder("revoke_patient", { patient: lost.patient });
  console.log(`    card revoked by the admin key  tx ${revoke.hash}`);
  const lostError = simulationError(await relayProgram.record_visit(lostVisit), spec);
  expectThat("a revoked card can no longer sign a visit", lostError?.name === "PatientNotEnrolled", errText(lostError));
  const replacement: Card = { patient: lost.patient, card: new SoftwareAuthenticator() };
  const replaced = await atDesk("enroll", enrollArgs(replacement.patient, replacement.card));
  console.log(`    replacement enrolled under the same handle  tx ${replaced.hash}`);
  const beforeReplacement = await balanceOf(kader);
  const replacementVisit = await signAndSubmit(
    await relayProgram.record_visit(await signVisit(replacement, await newVisit(replacement.patient))),
    spec,
  );
  console.log(`    tx ${replacementVisit.hash}`);
  const replacementPaid = (await balanceOf(kader)) - beforeReplacement;
  expectThat("the replacement card pays the visit", replacementPaid === expectedUpfront, `+${formatTusd(replacementPaid)}`);
  const joined = await asHolder("register_kader", { kader: newKader });
  const left = await asHolder("remove_kader", { kader: newKader });
  console.log(`    kader registered  tx ${joined.hash}`);
  console.log(`    kader removed     tx ${left.hash}`);
  const leftError = simulationError(
    await relayProgram.record_visit(await signVisit(replacement, await newVisit(replacement.patient, newKader))),
    spec,
  );
  expectThat("a removed kader can no longer be paid", leftError?.name === "KaderNotRegistered", errText(leftError));

  // ------------------------------------------------------------- unspent funds
  console.log("\n[demo 13/13] Unspent funds go back to the donor after the program's end date");
  const tooEarly = simulationError(await (await careProgramClient(programId, donor)).withdraw_unspent(), spec);
  expectThat(
    "the donor cannot withdraw before the end date",
    tooEarly?.name === "ProgramNotEnded",
    `${errText(tooEarly)}, ends ${new Date(deployment.careProgram.policy.endsAt * 1000).toISOString().slice(0, 10)}`,
  );
  const leftover = 50_000_000n;
  console.log(`    program   ${ending.contractId} (ends ${new Date(endingAt * 1000).toISOString()})  tx ${ending.tx}`);
  const funded = await depositToGrant(server, donor, deployment.token.contractId, grantAddress(ending.contractId, 1n), leftover);
  console.log(`    donor deposits ${formatTusd(leftover)}  tx ${funded.hash}`);
  const endedProgram = await careProgramClient(ending.contractId, donor);
  for (const giveUp = Date.now() + 180_000; ; await sleep(5_000)) {
    if (simulationError(await endedProgram.withdraw_unspent(), spec)?.name !== "ProgramNotEnded") break;
    if (Date.now() > giveUp) throw new Error("the program did not end in time");
  }
  const donorBefore = await balanceOf(donor.publicKey());
  const withdrawn = await signAndSubmit(await endedProgram.withdraw_unspent(), spec);
  console.log(`    withdrawn by the donor  tx ${withdrawn.hash}`);
  const returned = (await balanceOf(donor.publicKey())) - donorBefore;
  expectThat(
    "after the end date the donor withdraws what was not spent",
    returned === leftover && (await balanceOf(ending.contractId)) === 0n,
    `donor +${formatTusd(returned)}`,
  );

  // ---------------------------------------------------- Reflector compatibility
  console.log("\n[extra] The same contract reading Reflector's testnet FX feed (SEP-40)");
  let reflector: DemoRecord["reflector"];
  try {
    const deployed = await deployContract(server, admin, programWasm, programWasmHash, {
      admin: admin.publicKey(),
      operator: admin.publicKey(),
      token: deployment.token.contractId,
      oracle: REFLECTOR_FX_TESTNET,
      rp_id_hash: Buffer.from(deployment.careProgram.rpIdHash, "hex"),
      policy: policyArg(
        { donor: donor.publicKey(), endsAt: deployment.careProgram.policy.endsAt },
        { fiat: "EUR", tariffFiat: 3n, bonusFiat: 0n, maxPriceAge: 900 },
      ),
    });
    console.log(`    program  ${deployed.contractId} (oracle ${REFLECTOR_FX_TESTNET}, tariff 3 EUR)`);
    console.log(`    tx ${deployed.tx}`);
    const eur = (await (await oracleClient(REFLECTOR_FX_TESTNET)).lastprice({ asset: fiatAsset("EUR") })).result;
    const q = await (await careProgramClient(deployed.contractId)).quote();
    const qError = simulationError(q, spec);
    if (!eur || qError?.name === "StalePrice" || qError?.name === "PriceUnavailable") {
      record("care_program quotes from Reflector", "SKIP", `Reflector has no fresh EUR price: ${errText(qError)}`);
    } else {
      const value = q.result.unwrap();
      reflector = {
        programId: deployed.contractId,
        deployTx: deployed.tx,
        quote: value.toString(),
        eurPrice: eur.price.toString(),
        priceTimestamp: Number(eur.timestamp),
      };
      expectThat(
        "care_program quotes from Reflector",
        value === fiatToToken(3n, eur.price),
        `3 EUR = ${formatTusd(value)} (Reflector price ${eur.price}, ${new Date(Number(eur.timestamp) * 1000).toISOString()})`,
      );
    }
  } catch (err) {
    record("care_program quotes from Reflector", "SKIP", `external feed unavailable: ${(err as Error).message}`);
  }

  // ------------------------------------------------ fees paid by an OZ Relayer
  console.log("\n[extra] Fees paid through a self-hosted OpenZeppelin Relayer (fee bump)");
  const oz = ozRelayerFromFile();
  let sponsored: DemoRecord["sponsored"];
  if (!oz) {
    record("the OpenZeppelin Relayer pays a visit's fee", "SKIP", "no relayer/.env: run `make relayer` first");
  } else {
    try {
      const xlm = await tokenClient(Asset.native().contractId(TESTNET.networkPassphrase));
      const xlmOf = async (id: string) => (await xlm.balance({ id })).result;
      // The transaction's source is a fresh account that signs it and pays nothing.
      const submitter = Keypair.random();
      await friendbot(server, submitter.publicKey());
      const e = await enroll();
      const args = await signVisit(e, await newVisit(e.patient));
      const tx = await (await careProgramClient(programId, submitter)).record_visit(args);
      assertSimulated(tx, spec);
      await tx.sign();
      if (!tx.signed) throw new Error("the visit was not signed");
      const [kaderBefore, submitterBefore, sponsorBefore] = await Promise.all([
        balanceOf(kader),
        xlmOf(submitter.publicKey()),
        xlmOf(oz.account),
      ]);
      const out = await submitSponsored(server, oz, tx.signed);
      const [kaderAfter, submitterAfter, sponsorAfter] = await Promise.all([
        balanceOf(kader),
        xlmOf(submitter.publicKey()),
        xlmOf(oz.account),
      ]);
      console.log(`    fee bump tx ${out.hash} (relayer transaction ${out.relayerTxId})`);
      console.log(`    ${explorerTx(out.hash)}`);
      expectThat(
        "a visit sent through the OpenZeppelin Relayer pays the kader",
        kaderAfter - kaderBefore === expectedUpfront,
        `+${formatTusd(kaderAfter - kaderBefore)}`,
      );
      const fee = sponsorBefore - sponsorAfter;
      expectThat(
        "the relayer's account paid the fee and the transaction's source paid nothing",
        fee > 0n && submitterAfter === submitterBefore,
        `relayer -${fee} stroops, source ${submitterAfter - submitterBefore} stroops`,
      );
      sponsored = { visitTx: out.hash, relayerAccount: oz.account, source: submitter.publicKey(), feeStroops: fee.toString() };
    } catch (err) {
      record("the OpenZeppelin Relayer pays a visit's fee", "FAIL", (err as Error).message);
    }
  }

  const demo: DemoRecord = {
    ranAt: new Date().toISOString(),
    patientHandle: toHex(a.patient),
    enrollTx: a.tx,
    visitTx: paid.hash,
    amount: expectedTotal.toString(),
    upfront: expectedUpfront.toString(),
    kaderBalanceBefore: before.toString(),
    kaderBalanceAfter: after.toString(),
    ...(replayRejectedTx ? { replayRejectedTx } : {}),
    replayError: replayError?.name ?? "none",
    swappedKaderError: swapError?.name ?? "none",
    priceCap: { wrongRateTx, error: capError?.name ?? "none", restoredRateTx },
    beaconError: beaconError?.name ?? "none",
    dailyLimitError: dailyError?.name ?? "none",
    lottery: draws.map((d) => ({ visitTx: d.tx, audit: d.audit })),
    ...(auditPassedTx ? { auditPassedTx } : {}),
    ...(auditExpiredTx ? { auditExpiredTx } : {}),
    ...(heldReleasedTx ? { heldReleasedTx } : {}),
    bonusTx: bonus.hash,
    bonusAmount: expectedBonus.toString(),
    delegation: {
      caregiverAccount: caregiver.contractId,
      caregiverDeployTx: caregiver.hash,
      strangerAccount: stranger.contractId,
      strangerError: strangerError?.name ?? "none",
      patientAccount: d.account,
      patientAccountDeployTx: d.deployTx,
      enrollAccountTx: d.enrollTx,
      visitTx: delegated.hash,
      replayRejectedTx: delegatedReplay.hash ?? "",
      replayError: delegatedReplayError?.name ?? "none",
      draws: delegatedDraws.map((x) => ({ visitTx: x.tx, audit: x.audit })),
      ...(delegatedAuditTx ? { auditPassedTx: delegatedAuditTx } : {}),
      bonusTx: delegatedBonus.hash,
    },
    revocation: {
      enrollTx: lost.tx,
      revokeTx: revoke.hash,
      lostCardError: lostError?.name ?? "none",
      replacementTx: replaced.hash,
      replacementVisitTx: replacementVisit.hash,
      registerKaderTx: joined.hash,
      removeKaderTx: left.hash,
      removedKaderError: leftError?.name ?? "none",
    },
    unspent: {
      beforeEndError: tooEarly?.name ?? "none",
      programId: ending.contractId,
      deployTx: ending.tx,
      fundTx: funded.hash,
      endsAt: endingAt,
      withdrawTx: withdrawn.hash,
      amount: returned.toString(),
    },
    ...(sponsored ? { sponsored } : {}),
    grants: grants.map((g, i) => ({ id: g.id.toString(), address: g.address, amount: g.amount.toString(), depositTx: depositTxs[i] ?? "" })),
    ...(reflector ? { reflector } : {}),
    adminAccount: {
      deskFunctionError: deskFunctionError?.name ?? "none",
      deskDefaultRuleError: deskDefaultError?.name ?? "none",
      teamRuleId: teamRule.ruleId,
      teamRuleTx: teamRule.tx,
      teamEnrollTx: teamEnroll.hash,
      removeRuleTx: removeRule.hash,
      removedRuleError: removedRuleError?.name ?? "none",
    },
  };
  writeDeployment({ ...deployment, demo });

  const failed = checks.filter((c) => c.outcome === "FAIL");
  const width = Math.max(...checks.map((c) => c.name.length));
  console.log("\n== Summary ==");
  console.log(`  ${"Check".padEnd(width)}  Result  Detail`);
  for (const c of checks) {
    console.log(`  ${c.name.padEnd(width)}  ${c.outcome.padEnd(6)}  ${c.detail}`);
  }
  console.log("");
  console.log(`  care_program  ${explorerContract(programId)}`);
  console.log(`  fx_oracle     ${explorerContract(deployment.fxOracle.contractId)}`);
  console.log(`  TUSD (SAC)    ${explorerContract(deployment.token.contractId)}`);
  console.log(`  paid visit    ${explorerTx(paid.hash)}`);
  if (replayRejectedTx) console.log(`  failed replay ${explorerTx(replayRejectedTx)}`);
  if (auditPassedTx) console.log(`  audit passed  ${explorerTx(auditPassedTx)}`);
  console.log(`  bonus         ${explorerTx(bonus.hash)}`);
  console.log(`  caregiver tap ${explorerTx(delegated.hash)}`);
  console.log(`  card revoked  ${explorerTx(revoke.hash)}`);
  console.log(`  funds back    ${explorerTx(withdrawn.hash)}`);
  console.log("  Public values written to deployments/testnet.json; secrets to .env.");
  console.log(`\n${failed.length === 0 ? "DEMO PASSED" : `DEMO FAILED (${failed.length} check(s))`}`);
  if (failed.length > 0) process.exitCode = 1;
}

main().catch((err: unknown) => {
  console.error(`\nDEMO FAILED: ${err instanceof Error ? err.message : String(err)}`);
  if (err instanceof TxError && err.hash) console.error(`  tx ${explorerTx(err.hash)}`);
  process.exitCode = 1;
});
