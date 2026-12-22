// Stellar RPC plumbing: transaction submission, typed contract clients, error decoding.
import {
  Address,
  BASE_FEE,
  FeeBumpTransaction,
  Keypair,
  SorobanDataBuilder,
  Transaction,
  TransactionBuilder,
  contract,
  rpc,
  scValToNative,
  xdr,
} from "@stellar/stellar-sdk";

export const TESTNET = {
  rpcUrl: process.env.STELLAR_RPC_URL ?? "https://soroban-testnet.stellar.org",
  networkPassphrase: "Test SDF Network ; September 2015",
  friendbotUrl: "https://friendbot.stellar.org",
  explorer: "https://stellar.expert/explorer/testnet",
} as const;

export const explorerTx = (hash: string) => `${TESTNET.explorer}/tx/${hash}`;
export const explorerContract = (id: string) => `${TESTNET.explorer}/contract/${id}`;
export const explorerAccount = (id: string) => `${TESTNET.explorer}/account/${id}`;

/** Waits between tries when the RPC is too busy to simulate. */
const BUSY_WAITS_MS = [500, 1000, 2000, 4000];

/**
 * Repeats a simulation the public RPC turned away because its queue was full
 * ("preflight queue full; retry later"). A simulation sends nothing, so asking
 * again is safe. Every other error passes through.
 */
export async function retryWhenBusy<T>(ask: () => Promise<T>, waits: readonly number[] = BUSY_WAITS_MS): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await ask();
    } catch (err) {
      const message = (err as { message?: unknown } | undefined)?.message;
      const wait = waits[attempt];
      if (wait === undefined || typeof message !== "string" || !message.includes("queue full")) throw err;
      await new Promise((resolve) => setTimeout(resolve, wait));
    }
  }
}

/**
 * The most a transaction can offer for resources in its own fee field, a
 * uint32 of stroops: about 429.5 XLM. Storage rent can exceed it.
 */
const MAX_RESOURCE_FEE = 2n ** 32n - 1n - BigInt(BASE_FEE);

/**
 * Caps the resource fee a simulation puts in the transaction, because the SDK
 * refuses to build one above the limit. `minResourceFee` keeps the full price
 * for `signToPay`.
 */
export function capResourceFee(sim: rpc.Api.SimulateTransactionResponse): rpc.Api.SimulateTransactionResponse {
  if (rpc.Api.isSimulationSuccess(sim) && BigInt(sim.minResourceFee) > MAX_RESOURCE_FEE) {
    sim.transactionData.setResourceFee(MAX_RESOURCE_FEE.toString());
  }
  return sim;
}

export function rpcServer(): rpc.Server {
  const server = new rpc.Server(TESTNET.rpcUrl);
  const simulate = server.simulateTransaction.bind(server);
  server.simulateTransaction = async (...args) => capResourceFee(await retryWhenBusy(() => simulate(...args)));
  return server;
}

// ------------------------------------------------------------------- errors

export interface DecodedError {
  /** Contract error name (e.g. "NonceUsed") or a host-level category. */
  name: string;
  /** Contract error code, when the failure is a contract error. */
  code?: number;
  detail: string;
}

/** Failure carrying the transaction hash, when one reached the network. */
export class TxError extends Error {
  readonly hash?: string;
  readonly decoded?: DecodedError;

  constructor(message: string, hash?: string, decoded?: DecodedError) {
    super(message);
    this.hash = hash;
    this.decoded = decoded;
    this.name = "TxError";
  }
}

const CONTRACT_ERROR = /Error\(Contract, #(\d+)\)/;

function errorText(err: unknown): string {
  if (err instanceof TxError && err.decoded) return err.decoded.detail;
  if (err instanceof Error) return `${err.message}${err.cause ? ` ${String(err.cause)}` : ""}`;
  return String(err);
}

/**
 * Maps a simulation or execution failure to a name. Contract codes are looked up
 * in the deployed contract's own spec, so the names cannot drift from the Rust enum.
 */
export function decodeError(err: unknown, spec?: contract.Spec): DecodedError {
  if (err instanceof TxError && err.decoded) return err.decoded;
  const detail = errorText(err);
  const match = CONTRACT_ERROR.exec(detail);
  if (match) {
    const code = Number(match[1]);
    const known = spec?.errorCases().find((c) => c.value === code);
    return { name: known ? known.name.toString() : `ContractError${code}`, code, detail };
  }
  if (detail.includes("Error(Crypto, InvalidInput)")) {
    return { name: "InvalidSignature", detail };
  }
  if (detail.includes("Error(Auth,")) {
    return { name: "AuthorizationFailed", detail };
  }
  return { name: "Unknown", detail: detail.slice(0, 2000) };
}

/** Pulls `Error(Contract, #N)` style text out of a failed transaction's diagnostic events. */
export function diagnosticErrorText(response: rpc.Api.GetFailedTransactionResponse): string {
  const events = response.diagnosticEventsXdr ?? [];
  const parts: string[] = [];
  for (const { event } of events) {
    const { topics, data } = event.body.v0;
    for (const value of [...topics, data]) {
      if (value.type === "scvError") parts.push(formatScError(value.error));
    }
  }
  return [...new Set(parts)].join("; ");
}

/**
 * A failed simulation's error followed by every error value in its diagnostic
 * events, nested ones included. An account contract's own error code is only
 * there: the error itself reads `Error(Auth, InvalidAction)`.
 */
export function simulationErrorText(sim: rpc.Api.SimulateTransactionErrorResponse): string {
  const parts: string[] = [];
  const collect = (value: xdr.ScVal): void => {
    if (value.type === "scvError") parts.push(formatScError(value.error));
    if (value.type === "scvVec") (value.vec ?? []).forEach(collect);
  };
  for (const { event } of sim.events ?? []) {
    const { topics, data } = event.body.v0;
    [...topics, data].forEach(collect);
  }
  const errors = [...new Set(parts)].join("; ");
  return errors ? `${sim.error}; ${errors}` : sim.error;
}

/** Renders an ScError the way the host prints it, e.g. `Error(Contract, #3)`. */
export function formatScError(error: xdr.ScError): string {
  if (error.type === "sceContract") return `Error(Contract, #${error.contractCode})`;
  return `Error(${error.type.replace(/^sce/, "")}, ${error.code.name.replace(/^scec/, "")})`;
}

// --------------------------------------------------------------- submission

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export interface TxOutcome {
  hash: string;
  ledger: number;
  returnValue?: xdr.ScVal;
  /** Contract events emitted by the (single) operation. */
  events: xdr.ContractEvent[];
}

/** A signed transaction, wrapped in a fee bump when its price did not fit its own fee field. */
export type SignedTransaction = Transaction | FeeBumpTransaction;

/** The transaction itself, without the fee bump that may wrap it. */
export const unwrapped = (tx: SignedTransaction): Transaction =>
  tx instanceof FeeBumpTransaction ? tx.innerTransaction : tx;

function resourceFeeOf(tx: Transaction): bigint {
  const envelope = tx.toEnvelope();
  if (envelope.type !== "envelopeTypeTx" || envelope.v1.tx.ext.type !== "sorobanData") return 0n;
  return envelope.v1.tx.ext.sorobanData.resourceFee;
}

/**
 * Signs a prepared transaction for its source account. When the price was
 * capped (`capResourceFee`), the transaction gets the full price from a new
 * simulation, and a fee bump from the same account pays it: a fee bump's own
 * fee field has no such limit.
 */
export async function signToPay(
  server: Pick<rpc.Server, "simulateTransaction">,
  tx: Transaction,
  source: Keypair,
  others: Keypair[] = [],
): Promise<SignedTransaction> {
  if (resourceFeeOf(tx) < MAX_RESOURCE_FEE) {
    tx.sign(source, ...others);
    return tx;
  }
  const sim = await server.simulateTransaction(tx);
  if (!rpc.Api.isSimulationSuccess(sim)) {
    const detail = rpc.Api.isSimulationError(sim) ? simulationErrorText(sim) : "no result";
    throw new TxError(`simulation failed: ${detail}`, undefined, decodeError(detail));
  }
  const envelope = tx.toEnvelope();
  if (envelope.type !== "envelopeTypeTx") throw new Error("expected a version 1 transaction");
  const { sourceAccount, seqNum, cond, memo, operations } = envelope.v1.tx;
  const priced = new xdr.Transaction({
    sourceAccount,
    seqNum,
    cond,
    memo,
    operations,
    fee: Number(BASE_FEE),
    ext: xdr.TransactionExt.sorobanData(sim.transactionData.setResourceFee(sim.minResourceFee).build()),
  });
  const inner = new Transaction(
    xdr.TransactionEnvelope.envelopeTypeTx(new xdr.TransactionV1Envelope({ tx: priced, signatures: [] })),
    TESTNET.networkPassphrase,
  );
  inner.sign(source, ...others);
  const bump = TransactionBuilder.buildFeeBumpTransaction(source, BASE_FEE, inner, TESTNET.networkPassphrase);
  bump.sign(source);
  return bump;
}

/** Sends a signed transaction and waits for it to be applied. Throws TxError on failure. */
export async function submit(server: rpc.Server, tx: SignedTransaction): Promise<TxOutcome> {
  let sent = await server.sendTransaction(tx);
  for (let i = 0; sent.status === "TRY_AGAIN_LATER" && i < 10; i++) {
    await sleep(2000);
    sent = await server.sendTransaction(tx);
  }
  if (sent.status === "ERROR" || sent.status === "TRY_AGAIN_LATER") {
    const code = sent.errorResult?.result.type ?? sent.status;
    throw new TxError(`transaction rejected: ${code}`, sent.hash);
  }
  return confirm(server, sent.hash);
}

/** Waits for a sent transaction (by its hash) to be applied. Throws TxError if it failed. */
export async function confirm(server: rpc.Server, hash: string): Promise<TxOutcome> {
  const sent = { hash };
  const deadline = Date.now() + 120_000;
  for (;;) {
    const got = await server.getTransaction(sent.hash);
    if (got.status === rpc.Api.GetTransactionStatus.SUCCESS) {
      return {
        hash: sent.hash,
        ledger: got.ledger,
        returnValue: got.returnValue,
        events: got.events?.contractEventsXdr?.flat() ?? [],
      };
    }
    if (got.status === rpc.Api.GetTransactionStatus.FAILED) {
      const text = diagnosticErrorText(got);
      const code = got.resultXdr.result.type;
      throw new TxError(
        `transaction failed on-chain: ${code}${text ? ` (${text})` : ""}`,
        sent.hash,
        text ? decodeError(text) : undefined,
      );
    }
    if (Date.now() > deadline) {
      throw new TxError("transaction not confirmed within 120 s", sent.hash);
    }
    await sleep(1000);
  }
}

/** Builds, (for contract calls) simulates and prepares, signs and submits one operation. */
export async function submitOperation(
  server: rpc.Server,
  source: Keypair,
  operation: xdr.Operation,
  opts: { soroban: boolean; signers?: Keypair[] },
): Promise<TxOutcome> {
  const account = await server.getAccount(source.publicKey());
  let tx = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase: TESTNET.networkPassphrase,
  })
    .addOperation(operation)
    .setTimeout(120)
    .build();
  if (opts.soroban) {
    tx = await server.prepareTransaction(tx);
  }
  return submit(server, await signToPay(server, tx, source, opts.signers));
}

/**
 * Re-sends the operation of an already prepared Soroban transaction with the
 * same footprint and resources but a fresh sequence number, skipping
 * simulation. Used to put an expected rejection (a replay) on-chain as a
 * failed transaction anyone can inspect. Resolves to the failure. A failed
 * call pays no storage rent, so a capped offer is enough.
 */
export async function resendWithoutSimulation(source: Keypair, prepared: SignedTransaction): Promise<TxError> {
  const envelope = unwrapped(prepared).toEnvelope();
  if (envelope.type !== "envelopeTypeTx" || envelope.v1.tx.ext.type !== "sorobanData") {
    throw new Error("expected a prepared Soroban transaction");
  }
  const operation = envelope.v1.tx.operations[0];
  if (!operation) throw new Error("prepared transaction has no operation");
  const resources = new SorobanDataBuilder(envelope.v1.tx.ext.sorobanData);
  if (envelope.v1.tx.ext.sorobanData.resourceFee > MAX_RESOURCE_FEE) resources.setResourceFee(MAX_RESOURCE_FEE.toString());
  const server = rpcServer();
  const account = await server.getAccount(source.publicKey());
  const tx = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase: TESTNET.networkPassphrase,
  })
    .addOperation(operation)
    .setSorobanData(resources.build())
    .setTimeout(120)
    .build();
  tx.sign(source);
  try {
    await submit(server, tx);
  } catch (err) {
    if (err instanceof TxError && err.hash) return err;
    throw err;
  }
  throw new Error("re-sent transaction unexpectedly succeeded");
}

export async function friendbot(server: rpc.Server, address: string): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    const res = await fetch(`${TESTNET.friendbotUrl}/?addr=${encodeURIComponent(address)}`);
    if (res.ok) return;
    // Friendbot answers 400 when the account already exists; that is fine.
    try {
      await server.getAccount(address);
      return;
    } catch {
      if (attempt >= 3) {
        throw new Error(`friendbot failed for ${address}: HTTP ${res.status} ${await res.text()}`);
      }
      await sleep(2000 * attempt);
    }
  }
}

// ---------------------------------------------------------- contract clients

/** Native JS shapes of the contract's types, as `contract.Client` converts them. */
export interface Visit {
  patient: Buffer;
  kader: string;
  service: number;
  nonce: Buffer;
  beacon: Buffer;
}

export interface PatientRecord {
  pubkey: Buffer;
  cred_id: Buffer;
  counter: number;
}

export interface Policy {
  tariff_fiat: bigint;
  bonus_fiat: bigint;
  fiat: string;
  max_price_age: bigint;
  upfront_bps: number;
  audit_rate_bps: number;
  audit_window: bigint;
  min_visits_for_bonus: number;
  max_visit_payout: bigint;
  max_bonus_payout: bigint;
  donor: string;
  ends_at: bigint;
}

export interface ProgramConfig {
  admin: string;
  operator: string;
  token: string;
  oracle: string;
  rp_id_hash: Buffer;
  policy: Policy;
}

export type PayoutStatusName = "Open" | "Released" | "Failed";

/** The public view of a held payout. The audit draw is only in the VisitPaid event. */
export interface PayoutView {
  kader: string;
  patient: Buffer;
  held: bigint;
  due: bigint;
  status: { tag: PayoutStatusName };
}

export interface PaidVisit {
  total: bigint;
  upfront: bigint;
  held: bigint;
  due: bigint;
}

/** SEP-40 asset identifier. */
export type OracleAsset = { tag: "Other"; values: [string] } | { tag: "Stellar"; values: [string] };

export interface PriceData {
  price: bigint;
  timestamp: bigint;
}

type Call<T> = Promise<contract.AssembledTransaction<T>>;
type Opts = contract.MethodOptions;
type Wasm = { auth_data: Buffer; client_data_json: Buffer; sig: Buffer };

export interface CareProgram {
  register_kader(args: { kader: string }, opts?: Opts): Call<null>;
  register_auditor(args: { auditor: string }, opts?: Opts): Call<null>;
  register_clinician(args: { clinician: string }, opts?: Opts): Call<null>;
  enroll(args: { patient: Buffer; pubkey: Buffer; cred_id: Buffer }, opts?: Opts): Call<contract.Result<void>>;
  enroll_account(args: { patient: Buffer; account: string }, opts?: Opts): Call<contract.Result<void>>;
  remove_kader(args: { kader: string }, opts?: Opts): Call<contract.Result<void>>;
  remove_auditor(args: { auditor: string }, opts?: Opts): Call<contract.Result<void>>;
  remove_clinician(args: { clinician: string }, opts?: Opts): Call<contract.Result<void>>;
  revoke_patient(args: { patient: Buffer }, opts?: Opts): Call<contract.Result<void>>;
  withdraw_unspent(opts?: Opts): Call<contract.Result<bigint>>;
  patient_account(args: { patient: Buffer }, opts?: Opts): Call<string | undefined>;
  post_beacon(args: { value: Buffer }, opts?: Opts): Call<contract.Result<bigint>>;
  challenge(args: { visit: Visit }, opts?: Opts): Call<Buffer>;
  record_visit(args: { visit: Visit } & Wasm, opts?: Opts): Call<contract.Result<PaidVisit>>;
  audit_challenge(args: { visit_nonce: Buffer; auditor: string }, opts?: Opts): Call<Buffer>;
  pass_audit(args: { visit_nonce: Buffer; auditor: string } & Wasm, opts?: Opts): Call<contract.Result<bigint>>;
  fail_audit(args: { visit_nonce: Buffer; auditor: string }, opts?: Opts): Call<contract.Result<void>>;
  settle(args: { visit_nonce: Buffer }, opts?: Opts): Call<contract.Result<{ tag: PayoutStatusName }>>;
  attest_outcome(
    args: { clinician: string; patient: Buffer; kader: string; outcome: number },
    opts?: Opts,
  ): Call<contract.Result<bigint>>;
  quote(opts?: Opts): Call<contract.Result<bigint>>;
  today(opts?: Opts): Call<bigint>;
  beacon(opts?: Opts): Call<Buffer | undefined>;
  get_patient(args: { patient: Buffer }, opts?: Opts): Call<PatientRecord | undefined>;
  get_payout(args: { visit_nonce: Buffer }, opts?: Opts): Call<PayoutView | undefined>;
  reserved(opts?: Opts): Call<bigint>;
  visits(args: { patient: Buffer; kader: string }, opts?: Opts): Call<number>;
  outcome(args: { patient: Buffer }, opts?: Opts): Call<number | undefined>;
  is_kader(args: { kader: string }, opts?: Opts): Call<boolean>;
  is_auditor(args: { auditor: string }, opts?: Opts): Call<boolean>;
  is_clinician(args: { clinician: string }, opts?: Opts): Call<boolean>;
  is_used(args: { nonce: Buffer }, opts?: Opts): Call<boolean>;
  config(opts?: Opts): Call<ProgramConfig>;
}

export interface FxOracle {
  set_price(args: { asset: OracleAsset; price: bigint }, opts?: Opts): Call<contract.Result<bigint>>;
  lastprice(args: { asset: OracleAsset }, opts?: Opts): Call<PriceData | undefined>;
  decimals(opts?: Opts): Call<number>;
  base(opts?: Opts): Call<OracleAsset>;
}

export const fiatAsset = (symbol: string): OracleAsset => ({ tag: "Other", values: [symbol] });

export interface Token {
  balance(args: { id: string }, opts?: Opts): Call<bigint>;
  mint(args: { to: string; amount: bigint }, opts?: Opts): Call<null>;
  decimals(opts?: Opts): Call<number>;
}

function clientOptions(contractId: string, signer?: Keypair): contract.ClientOptions {
  const server = rpcServer();
  return {
    contractId,
    rpcUrl: TESTNET.rpcUrl,
    server,
    networkPassphrase: TESTNET.networkPassphrase,
    ...(signer
      ? {
          publicKey: signer.publicKey(),
          ...contract.basicNodeSigner(signer, TESTNET.networkPassphrase),
          signTransaction: async (unsigned: string) => {
            const tx = unwrapped(TransactionBuilder.fromXdr(unsigned, TESTNET.networkPassphrase));
            const signed = await signToPay(server, tx, signer);
            return { signedTxXdr: signed.toXdr(), signerAddress: signer.publicKey() };
          },
        }
      : {}),
  };
}

export async function careProgramClient(contractId: string, signer?: Keypair) {
  return contract.Client.from<CareProgram>(clientOptions(contractId, signer));
}

export async function tokenClient(contractId: string, signer?: Keypair) {
  return contract.Client.from<Token>(clientOptions(contractId, signer));
}

export async function oracleClient(contractId: string, signer?: Keypair) {
  return contract.Client.from<FxOracle>(clientOptions(contractId, signer));
}

/** Unwraps a contract `Result`. Failed calls normally stop earlier, at simulation. */
export function unwrap<T>(result: contract.Result<T>): T {
  if (result.isOk()) return result.unwrap();
  throw new TxError(`contract error: ${result.unwrapErr().message}`);
}

/** The decoded failure of a simulation, or undefined if it succeeded. */
export function simulationError(
  tx: contract.AssembledTransaction<unknown>,
  spec?: contract.Spec,
): DecodedError | undefined {
  return tx.simulation && rpc.Api.isSimulationError(tx.simulation)
    ? decodeError(tx.simulation.error, spec)
    : undefined;
}

/** Throws a decoded TxError if simulation failed, so nothing is sent. */
export function assertSimulated(tx: contract.AssembledTransaction<unknown>, spec?: contract.Spec): void {
  if (tx.simulation && rpc.Api.isSimulationError(tx.simulation)) {
    const decoded = decodeError(tx.simulation.error, spec);
    throw new TxError(`simulation failed: ${decoded.name}`, undefined, decoded);
  }
}

/**
 * Signs a simulated contract call and sends it through `submit`, so a failure
 * carries the transaction hash and the contract error decoded with `spec`.
 */
/** Sends a signed transaction and waits for it, for example through a fee sponsor. */
export type Sender = (tx: SignedTransaction) => Promise<TxOutcome>;

export async function signAndSubmit<T>(
  tx: contract.AssembledTransaction<T>,
  spec?: contract.Spec,
  send?: Sender,
): Promise<{ hash: string; result: T; events: xdr.ContractEvent[] }> {
  assertSimulated(tx, spec);
  try {
    await tx.sign();
  } catch (err) {
    throw new TxError(errorText(err), undefined, decodeError(err, spec));
  }
  if (!tx.signed) throw new TxError("transaction was not signed");
  try {
    const out = await (send ?? ((t: SignedTransaction) => submit(rpcServer(), t)))(tx.signed);
    const result = (out.returnValue ? tx.options.parseResultXdr(out.returnValue) : undefined) as T;
    return { hash: out.hash, result, events: out.events };
  } catch (err) {
    if (err instanceof TxError) {
      throw new TxError(err.message, err.hash, err.decoded ? decodeError(err.decoded.detail, spec) : undefined);
    }
    throw new TxError(errorText(err), undefined, decodeError(err, spec));
  }
}

/** The audit draw of a paid visit, read from its `VisitPaid` event. */
export function visitDrawnForAudit(events: xdr.ContractEvent[], contractId: string): boolean {
  for (const event of events) {
    const id = event.contractId;
    if (!id || Address.contract(Buffer.from(id.value)).toString() !== contractId) continue;
    const { topics, data } = event.body.v0;
    const name = topics[0];
    if (name?.type === "scvSymbol" && name.value === "visit_paid") {
      const fields = scValToNative(data) as { audit?: unknown };
      if (typeof fields.audit === "boolean") return fields.audit;
    }
  }
  throw new Error("no VisitPaid event in the transaction");
}

export function contractIdFromReturn(value: xdr.ScVal | undefined): string {
  if (!value) throw new Error("expected a contract address return value");
  return Address.fromScVal(value).toString();
}
