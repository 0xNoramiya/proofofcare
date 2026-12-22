// Puskesmas console + relayer. Serves the built web app on the same origin, so
// the WebAuthn credential (bound to RP_ID) works for enroll, visit and audit.
//
// The relayer only pays fees: record_visit needs no account authorization, the
// card's signature is the authority. The program's admin is a smart account
// (OpenZeppelin stellar-accounts): this console holds only its enrollment desk
// key, which the account lets call `enroll` and `enroll_account` and nothing
// else. The admin key that registers kaders, auditors and clinicians stays with
// `make setup`. The daily beacon and the rupiah price are signed by the
// operator, audits by the auditor and outcomes by the clinician. In a real
// program each role is a different person with their own key; this console
// holds those for the demo.
//
// A patient enrolled through a caregiver is a `patient_account` contract. Its
// visits and audits go through record_visit_for and pass_audit_for, which the
// account authorizes by delegating to the caregiver's card (CAP-71).
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { serve } from "@hono/node-server";
import { getConnInfo } from "@hono/node-server/conninfo";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import {
  PATIENTS_PATH,
  VISITS_PATH,
  WEB_DIST,
  keypairFromEnv,
  loadEnv,
  positiveFromEnv,
  readDeployment,
  settings,
} from "./config.ts";
import { beginDelegated, deployCardAccount, deployPatientAccount, type PendingDelegatedCall } from "./delegation.ts";
import { dailyBudget, queue, rateLimit } from "./limits.ts";
import { grantAddress, scanGrantDeposits, totalsByGrant, type GrantDeposit } from "./grants.ts";
import { ozRelayerFromFile, submitSponsored } from "./ozrelayer.ts";
import { callAsAccount, ed25519Signer } from "./smartaccount.ts";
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
  rpcServer,
  signAndSubmit,
  submit,
  tokenClient,
  unwrapped,
  visitDrawnForAudit,
  type CareProgram,
  type DecodedError,
  type PaidVisit,
  type PayoutStatusName,
  type SignedTransaction,
  type Visit,
} from "./stellar.ts";
import { FeeBumpTransaction, contract, rpc, type Transaction } from "@stellar/stellar-sdk";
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

if (!deployment.accountWasm) {
  throw new Error("deployments/testnet.json predates caregiver accounts. Run `make setup`.");
}
const accountWasm = deployment.accountWasm;
if (!deployment.adminAccount) {
  throw new Error("deployments/testnet.json predates the admin smart account. Run `make setup`.");
}
const adminAccount = deployment.adminAccount;
if (deployment.rpId !== config.rpId) {
  console.warn(
    `warning: the contract was deployed for RP_ID "${deployment.rpId}" but the server runs with ` +
      `RP_ID "${config.rpId}". Visits will fail with BadRpId. Re-run setup with the same RP_ID.`,
  );
}

const desk = ed25519Signer(keypairFromEnv("ENROLLER_SECRET"));
const auditorKeys = keypairFromEnv("AUDITOR_SECRET");
const stellarRpc = rpcServer();
// With `make relayer`, an OpenZeppelin Relayer pays the fees of the calls the
// relayer account submits (visits, audits through a caregiver, settlements):
// the relayer account signs and the OZ Relayer wraps each one in a fee bump.
const feeSponsor = ozRelayerFromFile();
const send = (tx: SignedTransaction) =>
  feeSponsor && !(tx instanceof FeeBumpTransaction) ? submitSponsored(stellarRpc, feeSponsor, tx) : submit(stellarRpc, tx);
if (feeSponsor) {
  console.log(`fees paid by the OpenZeppelin Relayer at ${feeSponsor.url} (account ${feeSponsor.account})`);
  const up = await fetch(`${feeSponsor.url}/api/v1/health`).then((r) => r.ok).catch(() => false);
  if (!up) console.warn("warning: the OpenZeppelin Relayer does not answer, so visits will fail. Run `make relayer` to start it again.");
}
const relayProgram = await careProgramClient(programId, relayer);
const operatorProgram = await careProgramClient(programId, keypairFromEnv("OPERATOR_SECRET"));
const auditorProgram = await careProgramClient(programId, auditorKeys);
const clinicianProgram = await careProgramClient(programId, keypairFromEnv("CLINICIAN_SECRET"));
const operatorOracle = await oracleClient(deployment.fxOracle.contractId, keypairFromEnv("OPERATOR_SECRET"));
const spec = relayProgram.spec;
const token = await tokenClient(deployment.token.contractId);

// ------------------------------------------------------------- local records

interface PatientEntry {
  handle: string;
  label: string;
  /** The card that taps for this patient: their own, or their caregiver's. */
  credentialId: string;
  enrollTx: string;
  enrolledAt: string;
  /** The key was made in a visitor's browser, not by a card. Reported by the browser: the contract cannot tell. */
  testCard?: boolean;
  /** Set for a patient enrolled through a caregiver: the patient's account and the caregiver card's account. */
  account?: string;
  accountTx?: string;
  caregiverAccount?: string;
  caregiverTx?: string;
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
  // Renamed into place, so a restart while writing cannot leave half a file.
  writeFileSync(`${path}.tmp`, `${JSON.stringify(file, null, 2)}\n`);
  renameSync(`${path}.tmp`, path);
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
/** Delegated calls waiting for the caregiver's tap, keyed by `visit:` or `audit:` and the visit nonce. */
const pendingDelegated = new Map<string, Pending<PendingDelegatedCall>>();
/** Paid visits by nonce, kept so a visitor can send their own signature again. The oldest are dropped first. */
const REPLAY_MAX = 100;
const replayable = new Map<
  string,
  | { kind: "card"; args: RecordVisitArgs; tx: Awaited<ReturnType<CareProgram["record_visit"]>> }
  | { kind: "delegated"; tx: Transaction }
>();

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
  PatientNotEnrolled: "This card is not enrolled in the program, or was revoked.",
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
  AuthorizationFailed: "The patient's account did not authorize this call (not a registered caregiver's card).",
  EnrollmentDeskRefused:
    "The program's admin account refused the enrollment desk key: its rule has expired or was removed. Run `make setup`.",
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

/** The assertion in the form `card_account` takes. */
function cardSignature(body: Record<string, unknown>) {
  const args = assertionArgs(body);
  return { authenticatorData: args.auth_data, clientDataJSON: args.client_data_json, signature: args.sig };
}

function delegatedFor(patient: PatientEntry) {
  return patient.account && patient.caregiverAccount
    ? { account: patient.account, caregiver: patient.caregiverAccount }
    : undefined;
}

/**
 * Decodes a failed call. Delegated calls are decoded here against the program's
 * errors; a refusal inside an account's `__check_auth` reads as
 * AuthorizationFailed unless it is one of the WebAuthn checks (codes 4 to 7,
 * the same in `card_account` and `care_program`).
 */
function decodeTxError(err: TxError): DecodedError {
  if (!err.decoded?.name.startsWith("ContractError")) return decodeError(err, spec);
  const detail = err.decoded.detail;
  const decoded = decodeError(detail, spec);
  const webauthn = decoded.code !== undefined && decoded.code >= 4 && decoded.code <= 7;
  return detail.includes("Error(Auth, InvalidAction)") && !webauthn ? { name: "AuthorizationFailed", detail } : decoded;
}

/**
 * Enrolls through the admin account's enrollment desk rule: the desk key signs,
 * the account checks the rule and its function_allowlist policy, the relayer
 * submits. A refusal by the account reads as EnrollmentDeskRefused; the
 * program's own errors (AlreadyEnrolled) pass through.
 */
async function enrollAtDesk(method: "enroll" | "enroll_account", args: Record<string, unknown>) {
  try {
    const tx = await callAsAccount(
      stellarRpc,
      relayer,
      { contractId: programId, method, args: spec.funcArgsToScVals(method, args) },
      adminAccount.contractId,
      [desk],
      [adminAccount.enrollmentDesk.ruleId],
    );
    return await send(tx);
  } catch (err) {
    if (err instanceof TxError && err.decoded?.detail.includes("Error(Auth, InvalidAction)")) {
      throw new TxError(err.message, err.hash, { name: "EnrollmentDeskRefused", detail: err.decoded.detail });
    }
    throw err;
  }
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
    return c.json(errorBody(decodeTxError(err), err.hash ? { txHash: err.hash } : {}), 422);
  }
  console.error(err);
  return c.json({ error: { name: "Internal", message: err.message } }, 500);
});

// The two contract reads take over a second, and the rate changes once a day.
// For display only: the contract reads the oracle itself when it pays.
const PRICE_TTL = 5 * 60 * 1000;
let shownPrice: { until: number; value: ReturnType<typeof readPrice> } | undefined;

async function readPrice() {
  const [quote, price] = await Promise.all([
    relayProgram.quote(),
    operatorOracle.lastprice({ asset: fiatAsset(policy.fiat) }),
  ]);
  return { total: quote.result.isOk() ? quote.result.unwrap() : undefined, price: price.result };
}

async function currentPrice() {
  if (!shownPrice || shownPrice.until < Date.now()) shownPrice = { until: Date.now() + PRICE_TTL, value: readPrice() };
  const reading = shownPrice;
  try {
    const shown = await reading.value;
    if (shown.total === undefined && shownPrice === reading) shownPrice = undefined;
    return shown;
  } catch (e) {
    if (shownPrice === reading) shownPrice = undefined;
    throw e;
  }
}

app.get("/api/config", async (c) => {
  const { total, price } = await currentPrice();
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
    donor: deployment.accounts.donor,
    endsAt: policy.endsAt,
    priceTimestamp: price ? Number(price.timestamp) : undefined,
    feeSponsor: feeSponsor ? { name: "OpenZeppelin Relayer", account: feeSponsor.account } : undefined,
    adminAccount: {
      contractId: adminAccount.contractId,
      deskRule: adminAccount.enrollmentDesk.ruleId,
      deskFunctions: adminAccount.enrollmentDesk.functions,
      deskValidUntilLedger: adminAccount.enrollmentDesk.validUntilLedger,
    },
  });
});

// On a public address anyone can press every button, and all of them share the
// relayer's XLM and the program's TUSD. A local console has no limits.
const isPublic = !["localhost", "127.0.0.1"].includes(new URL(config.origin).hostname);
const MINUTES_10 = 10 * 60 * 1000;
const allowRead = rateLimit(300, MINUTES_10);
const allowWrite = rateLimit(60, MINUTES_10);
const allowWriteToday = rateLimit(120, 24 * 60 * 60 * 1000);
const transactions = dailyBudget(positiveFromEnv("DAILY_TRANSACTIONS", 300));

/** The visitor's address. Fly's proxy sets its header itself; elsewhere the header could be forged. */
function visitor(c: Context): string {
  return (process.env.FLY_APP_NAME && c.req.header("fly-client-ip")) || getConnInfo(c).remote.address || "unknown";
}

const smallBody = bodyLimit({
  maxSize: 64 * 1024,
  onError: (c) => c.json({ error: { name: "BodyTooLarge", message: "The request is too large." } }, 413),
});
app.use("/api/*", smallBody, async (c, next) => {
  const who = visitor(c);
  if (isPublic && !(c.req.method === "GET" ? allowRead(who) : allowWrite(who) && allowWriteToday(who))) {
    return c.json({ error: { name: "TooManyRequests", message: "Too many requests from this address." } }, 429);
  }
  await next();
});

// These send transactions from shared accounts and rewrite the local lists, so
// they run one at a time: two at once would reuse a sequence number, or save
// over each other's entry.
const oneAtATime = queue();
for (const path of ["enroll", "visit/submit", "visit/replay", "audit/pass", "audit/fail", "settle", "outcome"]) {
  app.use(`/api/${path}`, async (c, next) => {
    if (isPublic && !transactions.left()) {
      return c.json({ error: { name: "DailyBudget", message: "This site has sent all its transactions for today." } }, 429);
    }
    await oneAtATime(next);
    // A malformed request is refused before anything is sent.
    if (c.res.status !== 400) transactions.spend();
  });
}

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
  const entry: PatientEntry = {
    handle: toHex(handle),
    label: nextLabel(patients.length),
    credentialId: credB64,
    enrollTx: "",
    enrolledAt: new Date().toISOString(),
    ...(body.testCard === true ? { testCard: true } : {}),
  };
  if (body.caregiver === true) {
    // The card belongs to a caregiver: it becomes a Stellar account, and the
    // patient gets an account that delegates to it.
    const card = await deployCardAccount(stellarRpc, relayer, accountWasm.cardAccount, {
      rpIdHash: createHash("sha256").update(config.rpId).digest(),
      publicKey: pubkey,
      credentialId,
    });
    const account = await deployPatientAccount(stellarRpc, relayer, accountWasm.patientAccount, {
      admin: adminAccount.contractId,
      program: programId,
      caregivers: [card.contractId],
    });
    const { hash } = await enrollAtDesk("enroll_account", { patient: handle, account: account.contractId });
    Object.assign(entry, {
      enrollTx: hash,
      account: account.contractId,
      accountTx: account.hash,
      caregiverAccount: card.contractId,
      caregiverTx: card.hash,
    });
  } else {
    const { hash } = await enrollAtDesk("enroll", {
      patient: handle,
      pubkey: Buffer.from(pubkey),
      cred_id: Buffer.from(credentialId),
    });
    entry.enrollTx = hash;
  }
  save(PATIENTS_PATH, [...patients, entry]);
  console.log(
    `enrolled ${entry.label}${entry.testCard ? " (test card)" : ""} handle=${entry.handle} tx=${entry.enrollTx}` +
      (entry.account ? ` account=${entry.account} caregiver=${entry.caregiverAccount}` : ""),
  );
  return c.json({
    handle: entry.handle,
    label: entry.label,
    txHash: entry.enrollTx,
    explorerUrl: explorerTx(entry.enrollTx),
    ...(entry.account
      ? {
          caregiver: {
            account: entry.account,
            accountTx: entry.accountTx,
            cardAccount: entry.caregiverAccount,
            cardAccountTx: entry.caregiverTx,
          },
        }
      : {}),
  });
});

app.get("/api/patients", (c) =>
  c.json(
    loadPatients().map(({ handle, label, credentialId, enrollTx, account, testCard }) => ({
      handle,
      label,
      credentialId,
      enrollTx,
      caregiver: Boolean(account),
      testCard: Boolean(testCard),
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
  const nonce = toHex(visit.nonce);
  const delegated = delegatedFor(patient);
  let challenge: Uint8Array;
  if (delegated) {
    // The caregiver's card signs the patient account's authorization payload.
    const call = await beginDelegated(stellarRpc, relayer, {
      program: programId,
      method: "record_visit_for",
      args: spec.funcArgsToScVals("record_visit_for", { visit }),
      ...delegated,
    });
    prune(pendingDelegated);
    pendingDelegated.set(`visit:${nonce}`, { value: call, label: patient.label, createdAt: Date.now() });
    challenge = call.payload;
  } else {
    challenge = (await relayProgram.challenge({ visit })).result;
  }
  prune(pendingVisits);
  pendingVisits.set(nonce, { value: visit, label: patient.label, createdAt: Date.now() });
  return c.json({
    nonce,
    challenge: base64urlEncode(challenge),
    rpId: config.rpId,
    credentialId: patient.credentialId,
    caregiver: Boolean(delegated),
    testCard: Boolean(patient.testCard),
    kader,
    service,
  });
});

app.post("/api/visit/submit", async (c) => {
  const body = await jsonBody(c);
  const nonce = str(body, "nonce");
  const pending = pendingVisits.get(nonce);
  if (!pending) throw new BadRequest("unknown or expired visit; request a new challenge");
  const delegated = pendingDelegated.get(`visit:${nonce}`);

  const before = await kaderBalance();
  let hash: string;
  let paid: PaidVisit;
  let events;
  if (delegated) {
    const tx = await delegated.value.finish(cardSignature(body));
    const out = await send(tx);
    if (!out.returnValue) throw new TxError("record_visit_for returned nothing", out.hash);
    ({ hash, events } = out);
    paid = (spec.funcResToNative("record_visit_for", out.returnValue) as contract.Result<PaidVisit>).unwrap();
    pendingDelegated.delete(`visit:${nonce}`);
    replayable.set(nonce, { kind: "delegated", tx: unwrapped(tx) });
  } else {
    const args: RecordVisitArgs = { visit: pending.value, ...assertionArgs(body) };
    const tx = await relayProgram.record_visit(args);
    const out = await signAndSubmit(tx, spec, send);
    ({ hash, events } = out);
    paid = out.result.unwrap();
    replayable.set(nonce, { kind: "card", args, tx });
  }
  for (const oldest of replayable.keys()) {
    if (replayable.size <= REPLAY_MAX) break;
    replayable.delete(oldest);
  }
  // The draw is not in the return value: only the VisitPaid event carries it.
  const audit = visitDrawnForAudit(events, programId);
  pendingVisits.delete(nonce);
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
    now: Math.floor(Date.now() / 1000),
    kader,
    patientLabel: pending.label,
    ...balances(before, after),
  });
});

app.post("/api/visit/replay", async (c) => {
  const paid = replayable.get(str(await jsonBody(c), "nonce"));
  if (!paid) throw new BadRequest("this visit's signature is no longer kept; record a new visit to replay it");
  // 1. Simulation: what any honest client sees before sending.
  const simulation =
    paid.kind === "card"
      ? (await relayProgram.record_visit(paid.args)).simulation
      : await stellarRpc.simulateTransaction(paid.tx);
  if (!(simulation && "error" in simulation)) {
    return c.json({ error: { name: "Unexpected", message: "Replay simulated successfully." } }, 500);
  }
  const simulated = decodeError(simulation.error, spec);
  // 2. On-chain: send it anyway with the paid visit's footprint, so the
  //    rejection is a failed transaction anyone can look up.
  let onChain: { txHash: string; explorerUrl: string; error: string } | undefined;
  const built = paid.kind === "card" ? paid.tx.built : paid.tx;
  if (built) {
    const failed = await resendWithoutSimulation(relayer, built);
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

/** Grants shown even before their first deposit. */
const GRANT_IDS = [1n, 2n, 3n];

// The RPC takes seconds to read a day of events, so deposits already found are
// kept, and a request reads only the ledgers since the last scan. The scans
// overlap by a few ledgers, and an event ID counts once.
const SCAN_OVERLAP = 5;
const grantDeposits = new Map<string, GrantDeposit>();
let grantsScannedTo: number | undefined;
let grantScan: Promise<void> | undefined;

async function scanGrants(): Promise<void> {
  const latest = (await stellarRpc.getLatestLedger()).sequence;
  let starts: number[];
  if (grantsScannedTo !== undefined) {
    starts = [Math.min(grantsScannedTo, latest) - SCAN_OVERLAP];
  } else {
    // From the program's deployment, but at most about 5.8 days back, inside
    // testnet RPC's event retention; one day if that is refused.
    const deployTx = deployment.transactions.deploy_care_program;
    const deployed = deployTx ? await stellarRpc.getTransaction(deployTx) : undefined;
    const deployedAt = deployed?.status === rpc.Api.GetTransactionStatus.SUCCESS ? deployed.ledger : 1;
    starts = [100_000, 17_280].map((back) => Math.max(latest - back, deployedAt));
  }
  for (const [i, start] of starts.entries()) {
    try {
      const scan = await scanGrantDeposits(stellarRpc, deployment.token.contractId, programId, start);
      for (const deposit of scan.deposits) grantDeposits.set(deposit.id, deposit);
      grantsScannedTo = Math.max(scan.scannedTo, grantsScannedTo ?? 0);
      return;
    } catch (err) {
      if (i === starts.length - 1) throw err;
    }
  }
}

/** Requests that arrive during a scan share it. */
function refreshGrants(): Promise<void> {
  grantScan ??= scanGrants().finally(() => {
    grantScan = undefined;
  });
  return grantScan;
}

app.get("/api/grants", async (c) => {
  await refreshGrants();
  const deposits = [...grantDeposits.values()];
  const totals = totalsByGrant(deposits);
  const ids = [...new Set([...GRANT_IDS, ...totals.keys()])].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return c.json({
    grants: ids.map((id) => ({
      id: id.toString(),
      address: grantAddress(programId, id),
      totalDisplay: formatTusd(totals.get(id) ?? 0n),
      deposits: deposits.filter((d) => d.grantId === id).map((d) => ({ txHash: d.txHash, from: d.from })),
    })),
  });
});

app.post("/api/audit/challenge", async (c) => {
  const body = await jsonBody(c);
  const visit = visitEntry(str(body, "nonce"));
  const patient = loadPatients().find((p) => p.handle === visit.handle);
  if (!patient) throw new BadRequest("unknown patient");
  const delegated = delegatedFor(patient);
  let challenge: Uint8Array;
  if (delegated) {
    // The auditor authorizes as an account; the caregiver's card taps for the patient's account.
    const call = await beginDelegated(stellarRpc, relayer, {
      program: programId,
      method: "pass_audit_for",
      args: spec.funcArgsToScVals("pass_audit_for", { visit_nonce: nonceOf(body), auditor }),
      ...delegated,
      cosigners: [auditorKeys],
    });
    prune(pendingDelegated);
    pendingDelegated.set(`audit:${visit.nonce}`, { value: call, label: patient.label, createdAt: Date.now() });
    challenge = call.payload;
  } else {
    challenge = (await auditorProgram.audit_challenge({ visit_nonce: nonceOf(body), auditor })).result;
  }
  return c.json({
    nonce: visit.nonce,
    challenge: base64urlEncode(challenge),
    rpId: config.rpId,
    credentialId: patient.credentialId,
    testCard: Boolean(patient.testCard),
    auditor,
  });
});

app.post("/api/audit/pass", async (c) => {
  const body = await jsonBody(c);
  const visit = visitEntry(str(body, "nonce"));
  const before = await kaderBalance();
  const delegated = pendingDelegated.get(`audit:${visit.nonce}`);
  let hash: string;
  let amount: bigint;
  if (delegated) {
    const out = await send(await delegated.value.finish(cardSignature(body)));
    if (!out.returnValue) throw new TxError("pass_audit_for returned nothing", out.hash);
    hash = out.hash;
    amount = (spec.funcResToNative("pass_audit_for", out.returnValue) as contract.Result<bigint>).unwrap();
    pendingDelegated.delete(`audit:${visit.nonce}`);
  } else {
    const out = await signAndSubmit(
      await auditorProgram.pass_audit({ visit_nonce: nonceOf(body), auditor, ...assertionArgs(body) }),
      spec,
    );
    hash = out.hash;
    amount = out.result.unwrap();
  }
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
  const { hash, result } = await signAndSubmit(await relayProgram.settle({ visit_nonce: nonceOf(body) }), spec, send);
  const status = result.unwrap().tag;
  console.log(`settled ${visit.label} nonce=${visit.nonce} status=${status} tx=${hash}`);
  return c.json({ txHash: hash, explorerUrl: explorerTx(hash), status, ...balances(before, await kaderBalance()) });
});

// ------------------------------------------------------------------ outcomes

/** Each patient costs two contract reads, so the list stops at the latest ones. */
const OUTCOME_ROWS = 50;

app.get("/api/outcomes", async (c) => {
  const rows = await Promise.all(
    loadPatients().slice(-OUTCOME_ROWS).map(async (p) => {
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

// Vite puts a hash of the content in the names under /assets, so those never change.
app.use(
  "/assets/*",
  serveStatic({
    root: WEB_DIST,
    onFound: (_path, c) => c.header("Cache-Control", "public, max-age=31536000, immutable"),
  }),
);
app.use(
  "/*",
  serveStatic({
    root: WEB_DIST,
    onFound: (path, c) => c.header("Cache-Control", path.endsWith(".html") ? "no-cache" : "public, max-age=86400"),
  }),
);
// Every page is at "/", behind a "#". A mistyped address gets the home page, as a 404.
const home = serveStatic({ root: WEB_DIST, path: "index.html", onFound: (_path, c) => c.status(404) });
app.get("*", (c, next) => (/^\/api\/|\.\w+$/.test(c.req.path) ? next() : home(c, next)));

if (!existsSync(WEB_DIST)) {
  console.warn("warning: web/dist not found; run `npm run build:web` (make dev does this).");
}

const host = process.env.HOST ?? "127.0.0.1";
serve({ fetch: app.fetch, port: config.port, hostname: host }, () => {
  console.log(`Proof of Care console on ${config.origin}/#/visit (public page: ${config.origin})`);
  console.log(`  RP_ID=${config.rpId} ORIGIN=${config.origin}`);
  console.log(`  care_program ${programId}`);
  console.log(`  fx_oracle    ${deployment.fxOracle.contractId}`);
  console.log(`  kader        ${kader}`);
  // The first scan is the long one: do it before someone opens the grants panel.
  refreshGrants().catch((err: unknown) => console.warn(`warning: reading grant deposits failed: ${String(err)}`));
  if (config.rpId === "localhost") {
    console.log(`  Phone (USB or wireless debugging): adb reverse tcp:${config.port} tcp:${config.port}`);
    console.log(`  then open http://localhost:${config.port}/#/visit in Chrome on the phone.`);
  }
});
