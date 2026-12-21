// Puskesmas console + relayer. Serves the built web app on the same origin, so
// the WebAuthn credential (bound to RP_ID) works for both enroll and visit.
//
// The relayer only pays fees: record_visit needs no account authorization, the
// card's signature is the authority. Enrollment is signed by the program admin.
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono, type Context } from "hono";
import {
  PATIENTS_PATH,
  WEB_DIST,
  keypairFromEnv,
  loadEnv,
  readDeployment,
  settings,
} from "./config.ts";
import { SERVICE_TB_VISIT, TARIFF, TOKEN_CODE, formatTusd } from "./program.ts";
import {
  TESTNET,
  TxError,
  careProgramClient,
  decodeError,
  explorerTx,
  resendWithoutSimulation,
  signAndSubmit,
  tokenClient,
  type CareProgram,
  type DecodedError,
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
const admin = keypairFromEnv("ADMIN_SECRET");
const relayer = keypairFromEnv("RELAYER_SECRET");
const programId = deployment.careProgram.contractId;
const kader = deployment.accounts.kader;

if (deployment.rpId !== config.rpId) {
  console.warn(
    `warning: the contract was deployed for RP_ID "${deployment.rpId}" but the server runs with ` +
      `RP_ID "${config.rpId}". Visits will fail with BadRpId. Re-run setup with the same RP_ID.`,
  );
}

const adminProgram = await careProgramClient(programId, admin);
const relayProgram = await careProgramClient(programId, relayer);
const spec = relayProgram.spec;
const token = await tokenClient(deployment.token.contractId);

// ------------------------------------------------------------------ patients

interface PatientEntry {
  handle: string;
  label: string;
  credentialId: string;
  enrollTx: string;
  enrolledAt: string;
}

interface PatientsFile {
  contractId: string;
  patients: PatientEntry[];
}

/** Local list for the picker. Labels are fictional; nothing here identifies a person. */
function loadPatients(): PatientEntry[] {
  if (!existsSync(PATIENTS_PATH)) return [];
  const file = JSON.parse(readFileSync(PATIENTS_PATH, "utf8")) as PatientsFile;
  return file.contractId === programId ? file.patients : [];
}

function savePatients(patients: PatientEntry[]): void {
  mkdirSync(dirname(PATIENTS_PATH), { recursive: true });
  const file: PatientsFile = { contractId: programId, patients };
  writeFileSync(PATIENTS_PATH, `${JSON.stringify(file, null, 2)}\n`);
}

function nextLabel(count: number): string {
  let n = count;
  let suffix = "";
  do {
    suffix = String.fromCharCode(65 + (n % 26)) + suffix;
    n = Math.floor(n / 26) - 1;
  } while (n >= 0);
  return `Patient ${suffix}`;
}

// -------------------------------------------------------------------- visits

type RecordVisitArgs = Parameters<CareProgram["record_visit"]>[0];

interface PendingVisit {
  visit: Visit;
  label: string;
  createdAt: number;
}

const PENDING_TTL_MS = 10 * 60 * 1000;
const PENDING_MAX = 100;
const pending = new Map<string, PendingVisit>();
let lastPaid: { args: RecordVisitArgs; tx: Awaited<ReturnType<CareProgram["record_visit"]>> } | undefined;

function prunePending(): void {
  const now = Date.now();
  for (const [nonce, p] of pending) {
    if (now - p.createdAt > PENDING_TTL_MS) pending.delete(nonce);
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
  TransferFailed: "Payment failed: program balance too low or the kader has no TUSD trustline.",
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

app.get("/api/config", (c) =>
  c.json({
    network: deployment.network,
    contractId: programId,
    tokenId: deployment.token.contractId,
    tokenCode: TOKEN_CODE,
    tariff: TARIFF.toString(),
    tariffDisplay: formatTusd(TARIFF),
    rpId: config.rpId,
    origin: config.origin,
    kader,
    explorer: TESTNET.explorer,
  }),
);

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
  savePatients([...patients, entry]);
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

  const visit: Visit = { patient: Buffer.from(fromHex(handle)), kader, service, nonce: randomBytes(16) };
  const challenge = (await relayProgram.challenge({ visit })).result;
  prunePending();
  const nonce = toHex(visit.nonce);
  pending.set(nonce, { visit, label: patient.label, createdAt: Date.now() });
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
  const visit = pending.get(nonce);
  if (!visit) throw new BadRequest("unknown or expired visit; request a new challenge");

  const clientDataJSON = b64(body, "clientDataJSON");
  try {
    const origin = (JSON.parse(new TextDecoder().decode(clientDataJSON)) as { origin?: unknown }).origin;
    if (origin !== config.origin) {
      return c.json(errorBody({ name: "OriginMismatch", detail: `got ${String(origin)}` }, {
        expectedOrigin: config.origin,
        origin,
      }), 422);
    }
  } catch {
    throw new BadRequest("clientDataJSON is not JSON");
  }
  let sig: Uint8Array;
  try {
    sig = derToCompactLowS(b64(body, "signatureDer"));
  } catch (err) {
    if (err instanceof BadRequest) throw err;
    throw new BadRequest(`signatureDer: ${(err as Error).message}`);
  }
  const args: RecordVisitArgs = {
    visit: visit.visit,
    auth_data: Buffer.from(b64(body, "authenticatorData")),
    client_data_json: Buffer.from(clientDataJSON),
    sig: Buffer.from(sig),
  };

  const before = await kaderBalance();
  const tx = await relayProgram.record_visit(args);
  const { hash } = await signAndSubmit(tx, spec);
  pending.delete(nonce);
  lastPaid = { args, tx };
  const after = await kaderBalance();
  console.log(`paid visit ${visit.label} nonce=${nonce} tx=${hash}`);
  return c.json({
    txHash: hash,
    explorerUrl: explorerTx(hash),
    amount: TARIFF.toString(),
    amountDisplay: formatTusd(TARIFF),
    kader,
    patientLabel: visit.label,
    kaderBalanceBefore: before.toString(),
    kaderBalanceAfter: after.toString(),
    kaderBalanceBeforeDisplay: formatTusd(before),
    kaderBalanceAfterDisplay: formatTusd(after),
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
  console.log(`  kader        ${kader}`);
  if (config.rpId === "localhost") {
    console.log(`  Phone (USB or wireless debugging): adb reverse tcp:${config.port} tcp:${config.port}`);
    console.log(`  then open http://localhost:${config.port} in Chrome on the phone.`);
  }
});
