// Stellar RPC plumbing: transaction submission, typed contract clients, error decoding.
import {
  Address,
  BASE_FEE,
  Keypair,
  TransactionBuilder,
  contract,
  rpc,
  xdr,
  type Transaction,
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

export function rpcServer(): rpc.Server {
  return new rpc.Server(TESTNET.rpcUrl);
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
  constructor(
    message: string,
    readonly hash?: string,
    readonly decoded?: DecodedError,
  ) {
    super(message);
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
}

/** Sends a signed transaction and waits for it to be applied. Throws TxError on failure. */
export async function submit(server: rpc.Server, tx: Transaction): Promise<TxOutcome> {
  let sent = await server.sendTransaction(tx);
  for (let i = 0; sent.status === "TRY_AGAIN_LATER" && i < 10; i++) {
    await sleep(2000);
    sent = await server.sendTransaction(tx);
  }
  if (sent.status === "ERROR" || sent.status === "TRY_AGAIN_LATER") {
    const code = sent.errorResult?.result.type ?? sent.status;
    throw new TxError(`transaction rejected: ${code}`, sent.hash);
  }

  const deadline = Date.now() + 120_000;
  for (;;) {
    const got = await server.getTransaction(sent.hash);
    if (got.status === rpc.Api.GetTransactionStatus.SUCCESS) {
      return { hash: sent.hash, ledger: got.ledger, returnValue: got.returnValue };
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
  tx.sign(source, ...(opts.signers ?? []));
  return submit(server, tx);
}

/**
 * Re-sends the operation of an already prepared Soroban transaction with the
 * same footprint and resources but a fresh sequence number, skipping
 * simulation. Used to put an expected rejection (a replay) on-chain as a
 * failed transaction anyone can inspect. Resolves to the failure.
 */
export async function resendWithoutSimulation(source: Keypair, prepared: Transaction): Promise<TxError> {
  const envelope = prepared.toEnvelope();
  if (envelope.type !== "envelopeTypeTx" || envelope.v1.tx.ext.type !== "sorobanData") {
    throw new Error("expected a prepared Soroban transaction");
  }
  const operation = envelope.v1.tx.operations[0];
  if (!operation) throw new Error("prepared transaction has no operation");
  const server = rpcServer();
  const account = await server.getAccount(source.publicKey());
  const tx = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase: TESTNET.networkPassphrase,
  })
    .addOperation(operation)
    .setSorobanData(envelope.v1.tx.ext.sorobanData)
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
}

export interface PatientRecord {
  pubkey: Buffer;
  cred_id: Buffer;
  counter: number;
}

export interface ProgramConfig {
  admin: string;
  token: string;
  rp_id_hash: Buffer;
  tariff: bigint;
}

type Call<T> = Promise<contract.AssembledTransaction<T>>;
type Opts = contract.MethodOptions;

export interface CareProgram {
  register_kader(args: { kader: string }, opts?: Opts): Call<null>;
  enroll(args: { patient: Buffer; pubkey: Buffer; cred_id: Buffer }, opts?: Opts): Call<contract.Result<void>>;
  challenge(args: { visit: Visit }, opts?: Opts): Call<Buffer>;
  record_visit(
    args: { visit: Visit; auth_data: Buffer; client_data_json: Buffer; sig: Buffer },
    opts?: Opts,
  ): Call<contract.Result<bigint>>;
  get_patient(args: { patient: Buffer }, opts?: Opts): Call<PatientRecord | undefined>;
  is_kader(args: { kader: string }, opts?: Opts): Call<boolean>;
  is_used(args: { nonce: Buffer }, opts?: Opts): Call<boolean>;
  config(opts?: Opts): Call<ProgramConfig>;
}

export interface Token {
  balance(args: { id: string }, opts?: Opts): Call<bigint>;
  mint(args: { to: string; amount: bigint }, opts?: Opts): Call<null>;
  decimals(opts?: Opts): Call<number>;
}

function clientOptions(contractId: string, signer?: Keypair): contract.ClientOptions {
  return {
    contractId,
    rpcUrl: TESTNET.rpcUrl,
    networkPassphrase: TESTNET.networkPassphrase,
    ...(signer
      ? {
          publicKey: signer.publicKey(),
          ...contract.basicNodeSigner(signer, TESTNET.networkPassphrase),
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

/** Throws a decoded TxError if simulation failed, so nothing is sent. */
export function assertSimulated(tx: contract.AssembledTransaction<unknown>, spec?: contract.Spec): void {
  if (tx.simulation && rpc.Api.isSimulationError(tx.simulation)) {
    const decoded = decodeError(tx.simulation.error, spec);
    throw new TxError(`simulation failed: ${decoded.name}`, undefined, decoded);
  }
}

/** Signs and sends a simulated contract call, returning its hash and result. */
export async function signAndSubmit<T>(
  tx: contract.AssembledTransaction<T>,
  spec?: contract.Spec,
): Promise<{ hash: string; result: T }> {
  assertSimulated(tx, spec);
  try {
    const sent = await tx.signAndSend();
    const hash = sent.sendTransactionResponse?.hash ?? sent.getTransactionResponse?.txHash;
    if (!hash) throw new Error("no transaction hash returned");
    return { hash, result: sent.result };
  } catch (err) {
    if (err instanceof TxError) throw err;
    throw new TxError(errorText(err), undefined, decodeError(err, spec));
  }
}

export function contractIdFromReturn(value: xdr.ScVal | undefined): string {
  if (!value) throw new Error("expected a contract address return value");
  return Address.fromScVal(value).toString();
}
