// Fee sponsorship through a self-hosted OpenZeppelin Relayer (`make relayer`).
// The app signs a transaction as usual; the relayer wraps it in a fee bump
// signed by its own account, which pays the fee. The inner transaction's
// source pays nothing.
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { FeeBumpTransaction, Transaction, rpc } from "@stellar/stellar-sdk";
import { TxError, confirm, type TxOutcome } from "./stellar.ts";

export const RELAYER_ENV_PATH = fileURLToPath(new URL("../../relayer/.env", import.meta.url));

export interface OzRelayer {
  url: string;
  apiKey: string;
  relayerId: string;
  /** The relayer's Stellar account, which pays the fees. */
  account: string;
}

/** Reads relayer/.env, written by `make relayer`. Undefined if the relayer was never set up. */
export function ozRelayerFromFile(path = RELAYER_ENV_PATH): OzRelayer | undefined {
  if (!existsSync(path)) return undefined;
  const env = Object.fromEntries(
    readFileSync(path, "utf8")
      .split("\n")
      .map((line) => line.match(/^([A-Z_]+)=(.*)$/))
      .filter((m): m is RegExpMatchArray => m !== null)
      .map((m) => [m[1], m[2]]),
  );
  const { OZ_RELAYER_URL: url, OZ_RELAYER_API_KEY: apiKey, OZ_RELAYER_ID: relayerId, OZ_RELAYER_ACCOUNT: account } = env;
  return url && apiKey && relayerId && account ? { url, apiKey, relayerId, account } : undefined;
}

interface Envelope<T> {
  success: boolean;
  data?: T;
  error?: string;
}

/** Calls the relayer's REST API and unwraps its `{success, data, error}` envelope. */
export async function ozApi<T>(relayer: Pick<OzRelayer, "url" | "apiKey">, method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${relayer.url}/api/v1${path}`, {
    method,
    headers: { Authorization: `Bearer ${relayer.apiKey}`, "Content-Type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await res.text();
  let parsed: Envelope<T> | undefined;
  try {
    parsed = JSON.parse(text) as Envelope<T>;
  } catch {
    // not JSON
  }
  if (!res.ok || !parsed?.success || parsed.data === undefined) {
    throw new OzRelayerError(res.status, parsed?.error ?? text.slice(0, 500));
  }
  return parsed.data;
}

export class OzRelayerError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(`OpenZeppelin Relayer HTTP ${status}: ${message}`);
    this.status = status;
  }
}

interface RelayerTransaction {
  id: string;
  hash?: string | null;
  status: "pending" | "sent" | "submitted" | "mined" | "confirmed" | "failed" | "expired" | "canceled";
  status_reason?: string | null;
}

/** Most the relayer may pay for one fee bump, in stroops (1 XLM). A paid visit costs about 0.3 XLM. */
export const SPONSORED_MAX_FEE = 10_000_000;

/**
 * Sends a signed transaction through the relayer as a fee bump, waits until
 * the relayer reports a hash and the network has applied it, and returns the
 * outcome read from the RPC (return value and events of the inner call).
 */
export async function submitSponsored(
  server: rpc.Server,
  relayer: OzRelayer,
  tx: Transaction | FeeBumpTransaction,
): Promise<TxOutcome & { relayerTxId: string }> {
  const path = `/relayers/${encodeURIComponent(relayer.relayerId)}/transactions`;
  const created = await ozApi<RelayerTransaction>(relayer, "POST", path, {
    network: "testnet",
    transaction_xdr: tx.toXDR(),
    fee_bump: true,
    max_fee: SPONSORED_MAX_FEE,
  });
  const deadline = Date.now() + 120_000;
  let current = created;
  while (!current.hash || !["submitted", "mined", "confirmed"].includes(current.status)) {
    if (["failed", "expired", "canceled"].includes(current.status)) {
      throw new TxError(`relayer reports ${current.status}: ${current.status_reason ?? "no reason given"}`, current.hash ?? undefined);
    }
    if (Date.now() > deadline) throw new TxError(`relayer transaction ${created.id} still ${current.status} after 120 s`);
    await new Promise((resolve) => setTimeout(resolve, 1000));
    current = await ozApi<RelayerTransaction>(relayer, "GET", `${path}/${encodeURIComponent(created.id)}`);
  }
  return { ...(await confirm(server, current.hash)), relayerTxId: created.id };
}
