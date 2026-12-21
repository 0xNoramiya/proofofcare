/**
 * A kader's withdrawal through a Stellar anchor: SEP-1 (stellar.toml), SEP-10
 * (sign-in with the account's key) and SEP-24 (interactive withdrawal).
 *
 * Used against Stellar's public test anchor (testanchor.stellar.org), which
 * accepts Circle's testnet USDC. Its payout to a bank is simulated by the
 * anchor: no rupiah or dollars move. The interactive form is a web page the
 * anchor hosts; this module does not open it.
 */
import {
  Asset,
  BASE_FEE,
  Keypair,
  Memo,
  Networks,
  Operation,
  StellarToml,
  TransactionBuilder,
  WebAuth,
  rpc,
} from "@stellar/stellar-sdk";
import { submit, type TxOutcome } from "./stellar.ts";

export const TEST_ANCHOR_DOMAIN = "testanchor.stellar.org";

export interface Anchor {
  domain: string;
  signingKey: string;
  webAuthEndpoint: string;
  sep24: string;
}

/** Reads the anchor's stellar.toml (SEP-1). */
export async function anchorFromToml(domain: string): Promise<Anchor> {
  const toml = await StellarToml.Resolver.resolve(domain);
  const { SIGNING_KEY, WEB_AUTH_ENDPOINT, TRANSFER_SERVER_SEP0024, NETWORK_PASSPHRASE } = toml;
  if (!SIGNING_KEY || !WEB_AUTH_ENDPOINT || !TRANSFER_SERVER_SEP0024) {
    throw new Error(`${domain}/.well-known/stellar.toml lacks SEP-10 or SEP-24 entries`);
  }
  if (NETWORK_PASSPHRASE && NETWORK_PASSPHRASE !== Networks.TESTNET) {
    throw new Error(`${domain} is not a testnet anchor (${NETWORK_PASSPHRASE})`);
  }
  return { domain, signingKey: SIGNING_KEY, webAuthEndpoint: WEB_AUTH_ENDPOINT, sep24: TRANSFER_SERVER_SEP0024 };
}

async function json<T>(response: Response, what: string): Promise<T> {
  const text = await response.text();
  if (!response.ok) throw new Error(`${what}: HTTP ${response.status} ${text.slice(0, 300)}`);
  return JSON.parse(text) as T;
}

/**
 * SEP-10: fetches the anchor's challenge, checks it (signed by the anchor's
 * SIGNING_KEY, for this account, home domain and web auth domain, no other
 * operations), signs it with the account's key and returns the anchor's JWT.
 */
export async function signIn(anchor: Anchor, keys: Keypair): Promise<string> {
  const url = new URL(anchor.webAuthEndpoint);
  url.searchParams.set("account", keys.publicKey());
  const challenge = await json<{ transaction: string }>(await fetch(url), "SEP-10 challenge");
  const webAuthDomain = new URL(anchor.webAuthEndpoint).hostname;
  const read = WebAuth.readChallengeTx(challenge.transaction, anchor.signingKey, Networks.TESTNET, anchor.domain, webAuthDomain);
  if (read.clientAccountID !== keys.publicKey()) throw new Error("SEP-10 challenge is for another account");
  const tx = TransactionBuilder.fromXDR(challenge.transaction, Networks.TESTNET);
  tx.sign(keys);
  const { token } = await json<{ token: string }>(
    await fetch(anchor.webAuthEndpoint, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ transaction: tx.toXDR() }),
    }),
    "SEP-10 token",
  );
  return token;
}

export interface Sep24Transaction {
  id: string;
  kind: string;
  status: string;
  amount_in?: string;
  amount_out?: string;
  amount_out_asset?: string;
  amount_fee?: string;
  fee_details?: { total: string; asset: string };
  withdraw_anchor_account?: string;
  withdraw_memo?: string;
  withdraw_memo_type?: "text" | "id" | "hash";
  stellar_transaction_id?: string;
  message?: string;
  started_at?: string;
  completed_at?: string;
}

/** SEP-24: starts an interactive withdrawal and returns its ID and the anchor's form URL. */
export async function startWithdrawal(
  anchor: Anchor,
  token: string,
  request: { asset: Asset; account: string; amount: string },
): Promise<{ id: string; url: string }> {
  const body = await json<{ type: string; id: string; url: string }>(
    await fetch(`${anchor.sep24}/transactions/withdraw/interactive`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({
        asset_code: request.asset.getCode(),
        asset_issuer: request.asset.getIssuer(),
        account: request.account,
        amount: request.amount,
        lang: "en",
      }),
    }),
    "SEP-24 withdraw",
  );
  if (body.type !== "interactive_customer_info_needed") throw new Error(`unexpected SEP-24 response type ${body.type}`);
  return { id: body.id, url: body.url };
}

export async function withdrawal(anchor: Anchor, token: string, id: string): Promise<Sep24Transaction> {
  const url = new URL(`${anchor.sep24}/transaction`);
  url.searchParams.set("id", id);
  const body = await json<{ transaction: Sep24Transaction }>(
    await fetch(url, { headers: { authorization: `Bearer ${token}` } }),
    "SEP-24 transaction",
  );
  return body.transaction;
}

/** Polls the withdrawal until its status is one of `until`, or `error`. Reports each new status. */
export async function waitForStatus(
  anchor: Anchor,
  token: string,
  id: string,
  until: readonly string[],
  opts: { timeoutMs: number; onStatus?: (status: string) => void },
): Promise<Sep24Transaction> {
  const deadline = Date.now() + opts.timeoutMs;
  let last = "";
  for (;;) {
    const t = await withdrawal(anchor, token, id);
    if (t.status !== last) opts.onStatus?.(t.status);
    last = t.status;
    if (until.includes(t.status) || t.status === "error") return t;
    if (Date.now() > deadline) throw new Error(`withdrawal ${id} still ${t.status} after ${opts.timeoutMs / 1000} s`);
    await new Promise((resolve) => setTimeout(resolve, 3000));
  }
}

function memoOf(t: Sep24Transaction): Memo {
  const memo = t.withdraw_memo;
  if (memo === undefined) return Memo.none();
  if (t.withdraw_memo_type === "id") return Memo.id(memo);
  if (t.withdraw_memo_type === "hash") return Memo.hash(Buffer.from(memo, "base64").toString("hex"));
  return Memo.text(memo);
}

/** Sends `amount_in` of the asset to the anchor's account with the anchor's memo. */
export async function payAnchor(server: rpc.Server, keys: Keypair, asset: Asset, t: Sep24Transaction): Promise<TxOutcome> {
  if (t.status !== "pending_user_transfer_start" || !t.withdraw_anchor_account || !t.amount_in) {
    throw new Error(`withdrawal ${t.id} is not waiting for a transfer (${t.status})`);
  }
  const account = await server.getAccount(keys.publicKey());
  const tx = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: Networks.TESTNET, memo: memoOf(t) })
    .addOperation(Operation.payment({ destination: t.withdraw_anchor_account, asset, amount: t.amount_in }))
    .setTimeout(120)
    .build();
  tx.sign(keys);
  return submit(server, tx);
}
