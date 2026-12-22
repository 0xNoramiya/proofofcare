// Paths, environment and the public deployment record shared by the server and scripts.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Keypair } from "@stellar/stellar-sdk";

export const ROOT = fileURLToPath(new URL("../../", import.meta.url));

/**
 * DEPLOYMENT=hosted selects the public console's own contracts, keys and
 * records, because its cards are bound to another RP ID. Unset is the local one.
 */
const NAME = process.env.DEPLOYMENT || "testnet";
if (NAME !== "testnet" && NAME !== "hosted") {
  throw new Error(`DEPLOYMENT must be "hosted" or unset, got "${NAME}"`);
}
const HOSTED = NAME === "hosted";
export const ENV_PATH = join(ROOT, HOSTED ? ".env.hosted" : ".env");
export const DEPLOYMENT_PATH = join(ROOT, "deployments", `${NAME}.json`);
const DATA_DIR = process.env.DATA_DIR || join(ROOT, "app", "data", HOSTED ? "hosted" : "");
export const PATIENTS_PATH = join(DATA_DIR, "patients.json");
export const VISITS_PATH = join(DATA_DIR, "visits.json");
const WASM_DIR = join(ROOT, "target", "wasm32v1-none", "release");
export const WASM_PATH = join(WASM_DIR, "care_program.wasm");
export const ORACLE_WASM_PATH = join(WASM_DIR, "fx_oracle.wasm");
export const CARD_ACCOUNT_WASM_PATH = join(WASM_DIR, "card_account.wasm");
export const PATIENT_ACCOUNT_WASM_PATH = join(WASM_DIR, "patient_account.wasm");
export const GRANT_RECEIVER_WASM_PATH = join(WASM_DIR, "grant_receiver.wasm");
export const ALLOWLIST_WASM_PATH = join(WASM_DIR, "function_allowlist.wasm");
export const CARE_BATCH_WASM_PATH = join(WASM_DIR, "care_batch.wasm");
export const WEB_DIST = join(ROOT, "web", "dist");

/** Names of the secrets setup writes to .env. Never logged, never committed. */
export const SECRET_NAMES = [
  "ADMIN_SECRET",
  "OPERATOR_SECRET",
  "RELAYER_SECRET",
  "ISSUER_SECRET",
  "KADER_SECRET",
  "KADER2_SECRET",
  "AUDITOR_SECRET",
  "CLINICIAN_SECRET",
  "ENROLLER_SECRET",
  "DONOR_SECRET",
] as const;
export type SecretName = (typeof SECRET_NAMES)[number];

export function loadEnv(): void {
  if (existsSync(ENV_PATH)) {
    process.loadEnvFile(ENV_PATH);
  }
}

export interface Settings {
  port: number;
  rpId: string;
  origin: string;
}

export function settings(): Settings {
  const port = Number(process.env.PORT ?? 8787);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    throw new Error(`PORT must be a TCP port, got ${process.env.PORT}`);
  }
  return {
    port,
    rpId: process.env.RP_ID ?? "localhost",
    origin: process.env.ORIGIN ?? `http://localhost:${port}`,
  };
}

/** A whole number above zero from the environment, or the default. */
export function positiveFromEnv(name: string, fallback: number): number {
  const value = Number(process.env[name] || fallback);
  if (!Number.isSafeInteger(value) || value <= 0) throw new Error(`${name} must be a whole number above zero`);
  return value;
}

export function keypairFromEnv(name: SecretName): Keypair {
  const secret = process.env[name];
  if (!secret) {
    throw new Error(`${name} is not set. Run \`make setup\` (or \`npm run setup\`) first.`);
  }
  return Keypair.fromSecret(secret);
}

/**
 * Rewrites .env with fresh secrets while keeping every other line (RP_ID,
 * ORIGIN, PORT, comments) the user put there.
 */
export function writeSecrets(secrets: Record<SecretName, string>): void {
  const kept = existsSync(ENV_PATH)
    ? readFileSync(ENV_PATH, "utf8")
        .split(/\r?\n/)
        .filter((line) => !SECRET_NAMES.some((name) => line.startsWith(`${name}=`)))
    : [];
  while (kept.length > 0 && kept.at(-1) === "") kept.pop();
  const lines = [...kept, ...SECRET_NAMES.map((name) => `${name}=${secrets[name]}`), ""];
  writeFileSync(ENV_PATH, lines.join("\n"), { mode: 0o600 });
  for (const name of SECRET_NAMES) {
    process.env[name] = secrets[name];
  }
}

/** Public values only. This file is committed; secrets never go here. */
export interface Deployment {
  network: "testnet";
  rpcUrl: string;
  networkPassphrase: string;
  explorer: string;
  deployedAt: string;
  rpId: string;
  origin: string;
  accounts: {
    admin: string;
    operator: string;
    relayer: string;
    issuer: string;
    kader: string;
    kader2: string;
    auditor: string;
    clinician: string;
    /** May withdraw unspent funds after `careProgram.policy.endsAt`. */
    donor: string;
  };
  token: {
    code: string;
    issuer: string;
    contractId: string;
    decimals: number;
  };
  careProgram: {
    contractId: string;
    wasmHash: string;
    rpIdHash: string;
    policy: {
      tariffFiat: string;
      bonusFiat: string;
      fiat: string;
      maxPriceAge: number;
      upfrontBps: number;
      auditRateBps: number;
      auditWindow: number;
      minVisitsForBonus: number;
      maxVisitPayout: string;
      maxBonusPayout: string;
      /** The program's end date, in seconds since 1970. */
      endsAt: number;
    };
  };
  /**
   * The program's admin: an OpenZeppelin smart account (Smart Account Kit's
   * testnet build of stellar-accounts 0.8.0). The default rule's signer is the
   * program holder's key; the enrollment desk rule lets one more key call only
   * `enroll` and `enroll_account` on this program until `validUntilLedger`.
   */
  adminAccount: {
    contractId: string;
    wasmHash: string;
    ed25519Verifier: string;
    /** Public key (G form) of the default rule's Ed25519 signer: `accounts.admin`. */
    holder: string;
    enrollmentDesk: {
      ruleId: number;
      name: string;
      /** Public key (G form) of the rule's Ed25519 signer, whose secret is ENROLLER_SECRET. */
      signer: string;
      functions: string[];
      validUntilLedger: number;
      policy: { contractId: string; wasmHash: string };
    };
  };
  /** Uploaded Wasm for the caregiver path. One instance of each is deployed per card and per patient. */
  accountWasm: {
    cardAccount: string;
    patientAccount: string;
  };
  fxOracle: {
    contractId: string;
    wasmHash: string;
    base: string;
    decimals: number;
    /** The rate posted at setup. */
    rate: { usdIdr: number; date: string; source: string; price: string; postedTx: string };
  };
  /** Setup transactions, by step. */
  transactions: Record<string, string>;
  /** Filled in by `make demo`. */
  demo?: DemoRecord;
}

export interface DemoRecord {
  ranAt: string;
  patientHandle: string;
  enrollTx: string;
  visitTx: string;
  /** The tariff in TUSD stroops at the oracle price, and the share paid at once. */
  amount: string;
  upfront: string;
  kaderBalanceBefore: string;
  kaderBalanceAfter: string;
  replayRejectedTx?: string;
  replayError: string;
  swappedKaderError: string;
  /** The operator posted a rate that would pay above the cap, then the real one again. */
  priceCap: { wrongRateTx: string; error: string; restoredRateTx: string };
  beaconError: string;
  dailyLimitError: string;
  /** Visits paid while drawing the audit lottery, with the draw for each. */
  lottery: Array<{ visitTx: string; audit: boolean }>;
  auditPassedTx?: string;
  auditExpiredTx?: string;
  heldReleasedTx?: string;
  bonusTx?: string;
  bonusAmount?: string;
  reflector?: { programId: string; deployTx: string; quote: string; eurPrice: string; priceTimestamp: number };
  /** A patient account paid through a caregiver's card (CAP-71 delegation). */
  delegation?: {
    caregiverAccount: string;
    caregiverDeployTx: string;
    strangerAccount: string;
    strangerError: string;
    patientAccount: string;
    patientAccountDeployTx: string;
    enrollAccountTx: string;
    visitTx: string;
    replayRejectedTx: string;
    replayError: string;
    draws: Array<{ visitTx: string; audit: boolean }>;
    auditPassedTx?: string;
    bonusTx: string;
  };
  /** A lost card revoked and replaced under the same handle, and a kader removed. */
  revocation?: {
    enrollTx: string;
    revokeTx: string;
    lostCardError: string;
    replacementTx: string;
    replacementVisitTx: string;
    registerKaderTx: string;
    removeKaderTx: string;
    removedKaderError: string;
  };
  /** A program that ended within the run: the donor withdraws what is left. */
  unspent?: { beforeEndError: string; programId: string; deployTx: string; fundTx: string; endsAt: number; withdrawTx: string; amount: string };
  /** A visit whose fee the OpenZeppelin Relayer paid with a fee bump. */
  sponsored?: { visitTx: string; relayerAccount: string; source: string; feeStroops: string };
  /** The admin smart account's rules: refusals for the desk key, and a rule added, used and removed. */
  adminAccount?: {
    deskFunctionError: string;
    deskDefaultRuleError: string;
    teamRuleId: number;
    teamRuleTx: string;
    teamEnrollTx: string;
    removeRuleTx: string;
    removedRuleError: string;
  };
  /** Deposits by the donor to grant deposit addresses (muxed contract addresses). */
  grants?: Array<{ id: string; address: string; amount: string; depositTx: string }>;
}

export function readDeployment(): Deployment {
  if (!existsSync(DEPLOYMENT_PATH)) {
    throw new Error(`${DEPLOYMENT_PATH} not found. Run \`make setup\` (or \`npm run setup\`) first.`);
  }
  return JSON.parse(readFileSync(DEPLOYMENT_PATH, "utf8")) as Deployment;
}

export function writeDeployment(deployment: Deployment): void {
  mkdirSync(dirname(DEPLOYMENT_PATH), { recursive: true });
  writeFileSync(DEPLOYMENT_PATH, `${JSON.stringify(deployment, null, 2)}\n`);
}
