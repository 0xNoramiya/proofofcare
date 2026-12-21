// Puskesmas console + relayer. Serves the built web app on the same origin, so
// the WebAuthn credential (bound to RP_ID) works for enroll, visit and audit.
//
// The relayer only pays fees: record_visit needs no account authorization, the
// card's signature is the authority. Enrollment is signed by the program admin,
// the daily beacon and the rupiah price by the operator, audits by the auditor
// and outcomes by the clinician. In a real program each role is a different
// person with their own key; this console holds them all for the demo.
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono, type Context } from "hono";
import {
  PATIENTS_PATH,
  VISITS_PATH,
  WEB_DIST,
  keypairFromEnv,
  loadEnv,
  readDeployment,
  settings,
} from "./config.ts";
import { ensureBeacon, refreshRateIfOlder } from "./operator.ts";
import {
  OUTCOME_CURED,
  OUTCOME_TREATMENT_COMPLETED,
  SERVICE_TB_VISIT,
  TOKEN_CODE,
  formatRupiah,
  formatTusd,
} from "./program.ts";
import {
  TESTNET,
  TxError,
  careProgramClient,
  decodeError,
  explorerTx,
  fiatAsset,
  oracleClient,
  resendWithoutSimulation,
  signAndSubmit,
  tokenClient,
  visitDrawnForAudit,
  type CareProgram,
  type DecodedError,
  type PayoutStatusName,
  type Visit,
} from "./stellar.ts";
import {
  base64urlDecode,
  base64urlEncode,
  derToCompactLowS,
  fromHex,
  spkiToUncompressed,
  toHex,
} from "./webauthn.ts";

loadEnv();
const config = settings();
const deployment = readDeployment();
if (!deployment.fxOracle) {
  throw new Error("deployments/testnet.json predates the rupiah oracle. Run `make setup`.");
}
const relayer = keypairFromEnv("RELAYER_SECRET");
const programId = deployment.careProgram.contractId;
const { kader, auditor, clinician } = deployment.accounts;
const policy = deployment.careProgram.policy;

if (deployment.rpId !== config.rpId) {
  console.warn(
    `warning: the contract was deployed for RP_ID "${deployment.rpId}" but the server runs with ` +
      `RP_ID "${config.rpId}". Visits will fail with BadRpId. Re-run setup with the same RP_ID.`,
  );
}

const adminProgram = await careProgramClient(programId, keypairFromEnv("ADMIN_SECRET"));
const relayProgram = await careProgramClient(programId, relayer);
const operatorProgram = await careProgramClient(programId, keypairFromEnv("OPERATOR_SECRET"));
const auditorProgram = await careProgramClient(programId, keypairFromEnv("AUDITOR_SECRET"));
const clinicianProgram = await careProgramClient(programId, keypairFromEnv("CLINICIAN_SECRET"));
const operatorOracle = await oracleClient(deployment.fxOracle.contractId, keypairFromEnv("OPERATOR_SECRET"));
const spec = relayProgram.spec;
const token = await tokenClient(deployment.token.contractId);

// ------------------------------------------------------------- local records

interface PatientEntry {
  handle: string;
  label: string;
  credentialId: string;
  enrollTx: string;
  enrolledAt: string;
}

/** A paid visit, kept so the console can list its held share. Status is read from the chain. */
interface VisitEntry {
  nonce: string;
  handle: string;
  label: string;
  txHash: string;
  total: string;
  upfront: string;
  held: string;
  audit: boolean;
  due: number;
  paidAt: string;
}

interface LocalFile<T> {
  contractId: string;
  entries: T[];
}

/** Local lists for the console. Labels are fictional; nothing here identifies a person. */
function load<T>(path: string): T[] {
  if (!existsSync(path)) return [];
  const file = JSON.parse(readFileSync(path, "utf8")) as LocalFile<T>;
  return file.contractId === programId ? (file.entries ?? []) : [];
}

function save<T>(path: string, entries: T[]): void {
  mkdirSync(dirname(path), { recursive: true });
  const file: LocalFile<T> = { contractId: programId, entries };
  writeFileSync(path, `${JSON.stringify(file, null, 2)}\n`);
}

const loadPatients = () => load<PatientEntry>(PATIENTS_PATH);
const loadVisits = () => load<VisitEntry>(VISITS_PATH);

function nextLabel(count: number): string {
  let n = count;
  let suffix = "";
  do {
    suffix = String.fromCharCode(65 + (n % 26)) + suffix;
    n = Math.floor(n / 26) - 1;
  } while (n >= 0);
  return `Patient ${suffix}`;
}

// --------------------------------------------------------------- daily upkeep

let upkeep: Promise<Buffer> | undefined;

/**
 * Today's beacon, posted by the operator if missing, and the rupiah price,
 * refreshed if older than 20 hours. Serialized so concurrent requests post once.
 */
function dailyBeacon(): Promise<Buffer> {
  const run = async () => {
    const refreshed = await refreshRateIfOlder(operatorOracle, 20 * 3600);
    if (refreshed.tx) console.log(`posted USD/IDR ${refreshed.rate?.usdIdr} tx=${refreshed.tx}`);
    const { beacon, tx } = await ensureBeacon(operatorProgram);
    if (tx) console.log(`posted today's beacon tx=${tx}`);
    return beacon;
  };
  const next = (upkeep ?? Promise.resolve(Buffer.alloc(0))).catch(() => Buffer.alloc(0)).then(run);
  upkeep = next;
  return next;
}

// -------------------------------------------------------------------- visits

type RecordVisitArgs = Parameters<CareProgram["record_visit"]>[0];

interface Pending<T> {
  value: T;
  label: string;
  createdAt: number;
}

const PENDING_TTL_MS = 10 * 60 * 1000;
const PENDING_MAX = 100;
const pendingVisits = new Map<string, Pending<Visit>>();
let lastPaid: { args: RecordVisitArgs; tx: Awaited<ReturnType<CareProgram["record_visit"]>> } | undefined;

function prune<T>(pending: Map<string, Pending<T>>): void {
  const now = Date.now();
  for (const [key, p] of pending) {
    if (now - p.createdAt > PENDING_TTL_MS) pending.delete(key);
  }
  while (pending.size > PENDING_MAX) {
    const oldest = pending.keys().next().value;
    if (oldest === undefined) break;
    pending.delete(oldest);
  }
}

const ERROR_TEXT: Record<string, string> = {
  KaderNotRegistered: "This kader is not registered in the program.",
  PatientNotEnrolled: "This card is not enrolled in the program.",
  NonceUsed: "This signature was already used. The contract rejects replays.",
  BadRpId: "The card signed for a different site (RP ID).",
  UserNotPresent: "The card did not report a physical tap.",
  BadClientData: "The signature does not match this visit.",
  CounterNotIncreasing: "The card's signature counter did not increase (possible cloned card).",
  TransferFailed: "Payment failed: the kader has no TUSD trustline.",
  BadBeacon: "The visit does not carry today's beacon. Request a new challenge.",
  DailyLimit: "This patient already had a paid visit today.",
  AuditorNotRegistered: "This auditor is not registered in the program.",
  PayoutNotFound: "No held payout for this visit.",
  NotSettleable: "This payout cannot be settled now (still in its audit window, or already settled).",
  AuditWindowClosed: "The audit window has closed. Settle the payout instead.",
  ClinicianNotRegistered: "This clinician is not registered in the program.",
  BonusAlreadyPaid: "An outcome was already attested for this patient.",
  NotEligible: "The kader has no paid visits with this patient.",
  PriceUnavailable: "The rupiah price is missing from the oracle.",
  StalePrice: "The rupiah price in the oracle is too old.",
  InsufficientFunds: "The program does not have enough unreserved TUSD.",
  PriceOutOfBounds: "At the oracle's price this payment would exceed the program's cap. Check the posted rate.",
  InvalidOutcome: "Unknown outcome code.",
  InvalidSignature: "The signature does not verify against the enrolled card.",
  OriginMismatch: "The assertion was made on a different origin than this server.",
};

function errorBody(decoded: DecodedError, extra: Record<string, unknown> = {}) {
  return {
    error: {
      name: decoded.name,
      ...(decoded.code !== undefined ? { code: decoded.code } : {}),
      message: ERROR_TEXT[decoded.name] ?? "The transaction failed.",
    },
    ...extra,
  };
}

async function kaderBalance(): Promise<bigint> {
  return (await token.balance({ id: kader })).result;
}

function balances(before: bigint, after: bigint) {
  return {
    kaderBalanceBefore: before.toString(),
    kaderBalanceAfter: after.toString(),
    kaderBalanceBeforeDisplay: formatTusd(before),
    kaderBalanceAfterDisplay: formatTusd(after),
  };
}

// ---------------------------------------------------------------- validation

class BadRequest extends Error {}

async function jsonBody(c: Context): Promise<Record<string, unknown>> {
  try {
    const body: unknown = await c.req.json();
    if (body && typeof body === "object" && !Array.isArray(body)) return body as Record<string, unknown>;
  } catch {
    // fall through
  }
  throw new BadRequest("expected a JSON object body");
}

function str(body: Record<string, unknown>, key: string): string {
  const value = body[key];
  if (typeof value !== "string" || value.length === 0 || value.length > 4096) {
    throw new BadRequest(`"${key}" must be a non-empty string`);
  }
  return value;
}

function b64(body: Record<string, unknown>, key: string): Uint8Array {
  try {
    return base64urlDecode(str(body, key));
  } catch (err) {
    if (err instanceof BadRequest) throw err;
    throw new BadRequest(`"${key}" must be base64url without padding`);
  }
}

function nonceOf(body: Record<string, unknown>): Buffer {
  const nonce = str(body, "nonce");
  if (!/^[0-9a-f]{32}$/.test(nonce)) throw new BadRequest('"nonce" must be 16 bytes of hex');
  return Buffer.from(fromHex(nonce));
}

/** Checks the browser's origin, then converts the assertion to the contract's byte forms. */
function assertionArgs(body: Record<string, unknown>) {
  const clientDataJSON = b64(body, "clientDataJSON");
  let origin: unknown;
  try {
    origin = (JSON.parse(new TextDecoder().decode(clientDataJSON)) as { origin?: unknown }).origin;
  } catch {
    throw new BadRequest("clientDataJSON is not JSON");
  }
  if (origin !== config.origin) {
    throw new TxError(`origin mismatch: ${String(origin)}`, undefined, {
      name: "OriginMismatch",
      detail: `got ${String(origin)}, expected ${config.origin}`,
    });
  }
  let sig: Uint8Array;
  try {
    sig = derToCompactLowS(b64(body, "signatureDer"));
  } catch (err) {
    if (err instanceof BadRequest) throw err;
    throw new BadRequest(`signatureDer: ${(err as Error).message}`);
  }
  return {
    auth_data: Buffer.from(b64(body, "authenticatorData")),
    client_data_json: Buffer.from(clientDataJSON),
    sig: Buffer.from(sig),
  };
}

function visitEntry(nonce: string): VisitEntry {
  const entry = loadVisits().find((v) => v.nonce === nonce);
  if (!entry) throw new BadRequest("unknown visit");
  return entry;
}

// ------------------------------------------------------------------- routes

const app = new Hono();

app.onError((err, c) => {
  if (err instanceof BadRequest) return c.json({ error: { name: "BadRequest", message: err.message } }, 400);
  if (err instanceof TxError) {
    console.error(`tx error: ${err.message}${err.hash ? ` (${err.hash})` : ""}`);
    return c.json(errorBody(decodeError(err, spec), err.hash ? { txHash: err.hash } : {}), 422);
  }
  console.error(err);
  return c.json({ error: { name: "Internal", message: err.message } }, 500);
});

app.get("/api/config", async (c) => {
  const quote = await relayProgram.quote();
  const total = quote.result.isOk() ? quote.result.unwrap() : undefined;
  const price = (await operatorOracle.lastprice({ asset: fiatAsset(policy.fiat) })).result;
  return c.json({
    network: deployment.network,
    contractId: programId,
    tokenId: deployment.token.contractId,
    oracleId: deployment.fxOracle.contractId,
    tokenCode: TOKEN_CODE,
    rpId: config.rpId,
    origin: config.origin,
    kader,
    auditor,
    clinician,
    explorer: TESTNET.explorer,
    tariffDisplay: formatRupiah(BigInt(policy.tariffFiat)),
    bonusDisplay: formatRupiah(BigInt(policy.bonusFiat)),
    quote: total?.toString(),
    quoteDisplay: total === undefined ? "price unavailable" : formatTusd(total),
    upfrontPercent: policy.upfrontBps / 100,
    auditPercent: policy.auditRateBps / 100,
    auditWindow: policy.auditWindow,
    priceTimestamp: price ? Number(price.timestamp) : undefined,
  });
});

app.post("/api/enroll", async (c) => {
  const body = await jsonBody(c);
  const credentialId = b64(body, "credentialId");
  if (credentialId.length < 16 || credentialId.length > 1023) {
    throw new BadRequest("credentialId has an implausible length");
  }
  let pubkey: Uint8Array;
  try {
    pubkey = spkiToUncompressed(b64(body, "publicKeySpki"));
  } catch (err) {
    if (err instanceof BadRequest) throw err;
    throw new BadRequest(`publicKeySpki: ${(err as Error).message}`);
  }

  const patients = loadPatients();
  const credB64 = base64urlEncode(credentialId);
  if (patients.some((p) => p.credentialId === credB64)) {
    throw new BadRequest("this card is already enrolled");
  }
  const handle = randomBytes(32);
  const { hash } = await signAndSubmit(
    await adminProgram.enroll({
      patient: handle,
      pubkey: Buffer.from(pubkey),
      cred_id: Buffer.from(credentialId),
    }),
    spec,
  );
  const entry: PatientEntry = {
    handle: toHex(handle),
    label: nextLabel(patients.length),
    credentialId: credB64,
    enrollTx: hash,
    enrolledAt: new Date().toISOString(),
  };
  save(PATIENTS_PATH, [...patients, entry]);
  console.log(`enrolled ${entry.label} handle=${entry.handle} tx=${hash}`);
  return c.json({ handle: entry.handle, label: entry.label, txHash: hash, explorerUrl: explorerTx(hash) });
});

app.get("/api/patients", (c) =>
  c.json(
    loadPatients().map(({ handle, label, credentialId, enrollTx }) => ({
      handle,
      label,
      credentialId,
      enrollTx,
    })),
  ),
);

app.post("/api/visit/challenge", async (c) => {
  const body = await jsonBody(c);
  const handle = str(body, "patient");
  const service = body.service ?? SERVICE_TB_VISIT;
  if (typeof service !== "number" || !Number.isInteger(service) || service < 0 || service > 0xffffffff) {
    throw new BadRequest('"service" must be a u32');
  }
  const patient = loadPatients().find((p) => p.handle === handle);
  if (!patient) throw new BadRequest("unknown patient handle");

  const beacon = await dailyBeacon();
  const visit: Visit = { patient: Buffer.from(fromHex(handle)), kader, service, nonce: randomBytes(16), beacon };
  const challenge = (await relayProgram.challenge({ visit })).result;
  prune(pendingVisits);
  const nonce = toHex(visit.nonce);
  pendingVisits.set(nonce, { value: visit, label: patient.label, createdAt: Date.now() });
  return c.json({
    nonce,
    challenge: base64urlEncode(challenge),
    rpId: config.rpId,
    credentialId: patient.credentialId,
    kader,
    service,
  });
});

app.post("/api/visit/submit", async (c) => {
  const body = await jsonBody(c);
  const nonce = str(body, "nonce");
  const pending = pendingVisits.get(nonce);
  if (!pending) throw new BadRequest("unknown or expired visit; request a new challenge");
  const args: RecordVisitArgs = { visit: pending.value, ...assertionArgs(body) };

  const before = await kaderBalance();
  const tx = await relayProgram.record_visit(args);
  const { hash, result, events } = await signAndSubmit(tx, spec);
  const paid = result.unwrap();
  // The draw is not in the return value: only the VisitPaid event carries it.
  const audit = visitDrawnForAudit(events, programId);
  pendingVisits.delete(nonce);
  lastPaid = { args, tx };
  const after = await kaderBalance();
  const entry: VisitEntry = {
    nonce,
    handle: toHex(pending.value.patient),
    label: pending.label,
    txHash: hash,
    total: paid.total.toString(),
    upfront: paid.upfront.toString(),
    held: paid.held.toString(),
    audit,
    due: Number(paid.due),
    paidAt: new Date().toISOString(),
  };
  save(VISITS_PATH, [...loadVisits(), entry]);
  console.log(`paid visit ${pending.label} nonce=${nonce} audit=${audit} tx=${hash}`);
  return c.json({
    nonce,
    txHash: hash,
    explorerUrl: explorerTx(hash),
    totalDisplay: formatTusd(paid.total),
    upfrontDisplay: formatTusd(paid.upfront),
    heldDisplay: formatTusd(paid.held),
    tariffDisplay: formatRupiah(BigInt(policy.tariffFiat)),
    audit,
    due: Number(paid.due),
    kader,
    patientLabel: pending.label,
    ...balances(before, after),
  });
});

app.post("/api/visit/replay", async (c) => {
  if (!lastPaid) throw new BadRequest("no paid visit to replay yet");
  // 1. Simulation: what any honest client sees before sending.
  const replay = await relayProgram.record_visit(lastPaid.args);
  if (!(replay.simulation && "error" in replay.simulation)) {
    return c.json({ error: { name: "Unexpected", message: "Replay simulated successfully." } }, 500);
  }
  const simulated = decodeError(replay.simulation.error, spec);
  // 2. On-chain: send it anyway with the paid visit's footprint, so the
  //    rejection is a failed transaction anyone can look up.
  let onChain: { txHash: string; explorerUrl: string; error: string } | undefined;
  if (lastPaid.tx.built) {
    const failed = await resendWithoutSimulation(relayer, lastPaid.tx.built);
    if (failed.hash) {
      onChain = {
        txHash: failed.hash,
        explorerUrl: explorerTx(failed.hash),
        error: failed.decoded ? decodeError(failed.decoded.detail, spec).name : "unknown",
      };
    }
  }
  console.log(`replay rejected: ${simulated.name}${onChain ? ` tx=${onChain.txHash}` : ""}`);
  return c.json({ ...errorBody(simulated), rejected: true, onChain });
});

// ------------------------------------------------------- payouts and audits

app.get("/api/payouts", async (c) => {
  const visits = loadVisits().slice(-20).reverse();
  const rows = await Promise.all(
    visits.map(async (v) => {
      const payout = (await relayProgram.get_payout({ visit_nonce: Buffer.from(fromHex(v.nonce)) })).result;
      const status: PayoutStatusName | "Unknown" = payout?.status.tag ?? "Unknown";
      return {
        nonce: v.nonce,
        label: v.label,
        txHash: v.txHash,
        upfrontDisplay: formatTusd(BigInt(v.upfront)),
        heldDisplay: formatTusd(BigInt(v.held)),
        audit: v.audit,
        due: v.due,
        status,
        paidAt: v.paidAt,
      };
    }),
  );
  return c.json({ now: Math.floor(Date.now() / 1000), payouts: rows });
});

app.post("/api/audit/challenge", async (c) => {
  const body = await jsonBody(c);
  const visit = visitEntry(str(body, "nonce"));
  const patient = loadPatients().find((p) => p.handle === visit.handle);
  if (!patient) throw new BadRequest("unknown patient");
  const challenge = (await auditorProgram.audit_challenge({ visit_nonce: nonceOf(body), auditor })).result;
  return c.json({
    nonce: visit.nonce,
    challenge: base64urlEncode(challenge),
    rpId: config.rpId,
    credentialId: patient.credentialId,
    auditor,
  });
});

app.post("/api/audit/pass", async (c) => {
  const body = await jsonBody(c);
  const visit = visitEntry(str(body, "nonce"));
  const before = await kaderBalance();
  const { hash, result } = await signAndSubmit(
    await auditorProgram.pass_audit({ visit_nonce: nonceOf(body), auditor, ...assertionArgs(body) }),
    spec,
  );
  const amount = result.unwrap();
  console.log(`audit passed ${visit.label} nonce=${visit.nonce} tx=${hash}`);
  return c.json({
    txHash: hash,
    explorerUrl: explorerTx(hash),
    amountDisplay: formatTusd(amount),
    ...balances(before, await kaderBalance()),
  });
});

app.post("/api/audit/fail", async (c) => {
  const body = await jsonBody(c);
  const visit = visitEntry(str(body, "nonce"));
  const { hash } = await signAndSubmit(await auditorProgram.fail_audit({ visit_nonce: nonceOf(body), auditor }), spec);
  console.log(`audit failed ${visit.label} nonce=${visit.nonce} tx=${hash}`);
  return c.json({ txHash: hash, explorerUrl: explorerTx(hash) });
});

app.post("/api/settle", async (c) => {
  const body = await jsonBody(c);
  const visit = visitEntry(str(body, "nonce"));
  const before = await kaderBalance();
  const { hash, result } = await signAndSubmit(await relayProgram.settle({ visit_nonce: nonceOf(body) }), spec);
  const status = result.unwrap().tag;
  console.log(`settled ${visit.label} nonce=${visit.nonce} status=${status} tx=${hash}`);
  return c.json({ txHash: hash, explorerUrl: explorerTx(hash), status, ...balances(before, await kaderBalance()) });
});

// ------------------------------------------------------------------ outcomes

app.get("/api/outcomes", async (c) => {
  const rows = await Promise.all(
    loadPatients().map(async (p) => {
      const patient = Buffer.from(fromHex(p.handle));
      const [visits, outcome] = await Promise.all([
        relayProgram.visits({ patient, kader }),
        relayProgram.outcome({ patient }),
      ]);
      return { handle: p.handle, label: p.label, visits: visits.result, outcome: outcome.result ?? null };
    }),
  );
  return c.json(rows);
});

app.post("/api/outcome", async (c) => {
  const body = await jsonBody(c);
  const handle = str(body, "patient");
  const outcome = body.outcome;
  if (outcome !== OUTCOME_CURED && outcome !== OUTCOME_TREATMENT_COMPLETED) {
    throw new BadRequest('"outcome" must be 1 (cured) or 2 (treatment completed)');
  }
  const patient = loadPatients().find((p) => p.handle === handle);
  if (!patient) throw new BadRequest("unknown patient handle");
  const before = await kaderBalance();
  const { hash, result } = await signAndSubmit(
    await clinicianProgram.attest_outcome({ clinician, patient: Buffer.from(fromHex(handle)), kader, outcome }),
    spec,
  );
  const amount = result.unwrap();
  console.log(`outcome ${outcome} for ${patient.label} tx=${hash}`);
  return c.json({
    txHash: hash,
    explorerUrl: explorerTx(hash),
    amountDisplay: formatTusd(amount),
    bonusDisplay: formatRupiah(BigInt(policy.bonusFiat)),
    ...balances(before, await kaderBalance()),
  });
});

app.use("/*", serveStatic({ root: WEB_DIST }));
app.get("*", serveStatic({ root: WEB_DIST, path: "index.html" }));

if (!existsSync(WEB_DIST)) {
  console.warn("warning: web/dist not found; run `npm run build:web` (make dev does this).");
}

const host = process.env.HOST ?? "127.0.0.1";
serve({ fetch: app.fetch, port: config.port, hostname: host }, () => {
  console.log(`Proof of Care console on http://${host}:${config.port}`);
  console.log(`  RP_ID=${config.rpId} ORIGIN=${config.origin}`);
  console.log(`  care_program ${programId}`);
  console.log(`  fx_oracle    ${deployment.fxOracle.contractId}`);
  console.log(`  kader        ${kader}`);
  if (config.rpId === "localhost") {
    console.log(`  Phone (USB or wireless debugging): adb reverse tcp:${config.port} tcp:${config.port}`);
    console.log(`  then open http://localhost:${config.port} in Chrome on the phone.`);
  }
});
