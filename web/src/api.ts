// Typed calls to the console server (same origin).

export interface AppConfig {
  network: string;
  contractId: string;
  tokenId: string;
  tokenCode: string;
  tariff: string;
  tariffDisplay: string;
  rpId: string;
  origin: string;
  kader: string;
  explorer: string;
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

export interface PaidVisit {
  txHash: string;
  explorerUrl: string;
  amount: string;
  amountDisplay: string;
  kader: string;
  patientLabel: string;
  kaderBalanceBefore: string;
  kaderBalanceAfter: string;
  kaderBalanceBeforeDisplay: string;
  kaderBalanceAfterDisplay: string;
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

export const api = {
  config: () => call<AppConfig>("GET", "/api/config"),
  patients: () => call<Patient[]>("GET", "/api/patients"),
  enroll: (credentialId: string, publicKeySpki: string) =>
    call<EnrollResult>("POST", "/api/enroll", { credentialId, publicKeySpki }),
  challenge: (patient: string, service: number) =>
    call<Challenge>("POST", "/api/visit/challenge", { patient, service }),
  submit: (body: { nonce: string; authenticatorData: string; clientDataJSON: string; signatureDer: string }) =>
    call<PaidVisit>("POST", "/api/visit/submit", body),
  replay: () => call<ReplayResult>("POST", "/api/visit/replay"),
};
