// Typed calls to the console server (same origin).

export interface AppConfig {
  network: string;
  contractId: string;
  tokenId: string;
  oracleId: string;
  tokenCode: string;
  rpId: string;
  origin: string;
  kader: string;
  auditor: string;
  clinician: string;
  explorer: string;
  tariffDisplay: string;
  bonusDisplay: string;
  quote?: string;
  quoteDisplay: string;
  upfrontPercent: number;
  auditPercent: number;
  auditWindow: number;
  priceTimestamp?: number;
}

export interface Patient {
  handle: string;
  label: string;
  credentialId: string;
  enrollTx: string;
}

export interface EnrollResult {
  handle: string;
  label: string;
  txHash: string;
  explorerUrl: string;
}

export interface Challenge {
  nonce: string;
  challenge: string;
  rpId: string;
  credentialId: string;
  kader: string;
  service: number;
}

interface Balances {
  kaderBalanceBefore: string;
  kaderBalanceAfter: string;
  kaderBalanceBeforeDisplay: string;
  kaderBalanceAfterDisplay: string;
}

export interface PaidVisit extends Balances {
  nonce: string;
  txHash: string;
  explorerUrl: string;
  totalDisplay: string;
  upfrontDisplay: string;
  heldDisplay: string;
  tariffDisplay: string;
  /** Drawn for audit, read from the VisitPaid event. */
  audit: boolean;
  /** End of the audit window, unix seconds (ledger time). */
  due: number;
  kader: string;
  patientLabel: string;
}

export type PayoutStatus = "Open" | "Released" | "Failed" | "Unknown";

export interface PayoutRow {
  nonce: string;
  label: string;
  txHash: string;
  upfrontDisplay: string;
  heldDisplay: string;
  audit: boolean;
  due: number;
  status: PayoutStatus;
  paidAt: string;
}

export interface AuditChallenge {
  nonce: string;
  challenge: string;
  rpId: string;
  credentialId: string;
  auditor: string;
}

export interface TxResult extends Partial<Balances> {
  txHash: string;
  explorerUrl: string;
  amountDisplay?: string;
  status?: PayoutStatus;
}

export interface OutcomeRow {
  handle: string;
  label: string;
  visits: number;
  outcome: number | null;
}

export interface ReplayResult {
  rejected: boolean;
  error: { name: string; code?: number; message: string };
  onChain?: { txHash: string; explorerUrl: string; error: string };
}

/** A failure reported by the server, usually a decoded contract error. */
export class ApiError extends Error {
  constructor(
    readonly errorName: string,
    message: string,
    readonly code?: number,
    readonly txHash?: string,
  ) {
    super(message);
  }
}

async function call<T>(method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method,
    headers: body === undefined ? {} : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = (await res.json().catch(() => ({}))) as {
    error?: { name?: string; message?: string; code?: number };
    txHash?: string;
  };
  if (!res.ok) {
    const e = data.error ?? {};
    throw new ApiError(e.name ?? `HTTP ${res.status}`, e.message ?? res.statusText, e.code, data.txHash);
  }
  return data as T;
}

type Assertion = { authenticatorData: string; clientDataJSON: string; signatureDer: string };

export const api = {
  config: () => call<AppConfig>("GET", "/api/config"),
  patients: () => call<Patient[]>("GET", "/api/patients"),
  enroll: (credentialId: string, publicKeySpki: string) =>
    call<EnrollResult>("POST", "/api/enroll", { credentialId, publicKeySpki }),
  challenge: (patient: string, service: number) =>
    call<Challenge>("POST", "/api/visit/challenge", { patient, service }),
  submit: (body: { nonce: string } & Assertion) => call<PaidVisit>("POST", "/api/visit/submit", body),
  replay: () => call<ReplayResult>("POST", "/api/visit/replay"),
  payouts: () => call<{ now: number; payouts: PayoutRow[] }>("GET", "/api/payouts"),
  auditChallenge: (nonce: string) => call<AuditChallenge>("POST", "/api/audit/challenge", { nonce }),
  passAudit: (body: { nonce: string } & Assertion) => call<TxResult>("POST", "/api/audit/pass", body),
  failAudit: (nonce: string) => call<TxResult>("POST", "/api/audit/fail", { nonce }),
  settle: (nonce: string) => call<TxResult>("POST", "/api/settle", { nonce }),
  outcomes: () => call<OutcomeRow[]>("GET", "/api/outcomes"),
  attest: (patient: string, outcome: number) => call<TxResult>("POST", "/api/outcome", { patient, outcome }),
};
