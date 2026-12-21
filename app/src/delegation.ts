// Caregiver delegation (CAP-71, Protocol 27). A patient who cannot tap is
// represented by a `patient_account` contract that checks no signature itself
// and delegates to registered caregivers' `card_account`s. A caregiver taps
// their own card over the authorization payload; the relayer submits.
import {
  Account,
  Address,
  BASE_FEE,
  Keypair,
  Operation,
  TransactionBuilder,
  authorizeEntry,
  buildAuthorizationEntryPreimage,
  buildWithDelegatesEntry,
  hash,
  rpc,
  xdr,
  type Transaction,
} from "@stellar/stellar-sdk";
import {
  TESTNET,
  TxError,
  contractIdFromReturn,
  decodeError,
  simulationErrorText,
  submit,
  submitOperation,
  type TxOutcome,
} from "./stellar.ts";
import { randomBytes } from "node:crypto";

/** One WebAuthn assertion, as `card_account` takes it. */
export interface CardSignature {
  authenticatorData: Uint8Array;
  clientDataJSON: Uint8Array;
  /** 64-byte compact low-S P-256 signature. */
  signature: Uint8Array;
}

/** The `CardSignature` struct as an ScVal map (symbol keys, sorted). */
export function cardSignatureScVal(sig: CardSignature): xdr.ScVal {
  const entry = (key: string, value: Uint8Array) =>
    new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol(key), val: xdr.ScVal.scvBytes(Buffer.from(value)) });
  return xdr.ScVal.scvMap([
    entry("authenticator_data", sig.authenticatorData),
    entry("client_data_json", sig.clientDataJSON),
    entry("signature", sig.signature),
  ]);
}

async function deploy(server: rpc.Server, source: Keypair, wasmHash: string, args: xdr.ScVal[]): Promise<TxOutcome & { contractId: string }> {
  const out = await submitOperation(
    server,
    source,
    Operation.createCustomContract({
      address: new Address(source.publicKey()),
      wasmHash: Buffer.from(wasmHash, "hex"),
      salt: randomBytes(32),
      constructorArgs: args,
    }),
    { soroban: true },
  );
  return { ...out, contractId: contractIdFromReturn(out.returnValue) };
}

/** Deploys a caregiver's card as a Stellar account. */
export function deployCardAccount(
  server: rpc.Server,
  source: Keypair,
  wasmHash: string,
  card: { rpIdHash: Uint8Array; publicKey: Uint8Array; credentialId: Uint8Array },
) {
  return deploy(server, source, wasmHash, [
    xdr.ScVal.scvBytes(Buffer.from(card.rpIdHash)),
    xdr.ScVal.scvBytes(Buffer.from(card.publicKey)),
    xdr.ScVal.scvBytes(Buffer.from(card.credentialId)),
  ]);
}

/** Deploys a patient's account: `admin` manages caregivers, `program` is the only contract it authorizes. */
export function deployPatientAccount(
  server: rpc.Server,
  source: Keypair,
  wasmHash: string,
  params: { admin: string; program: string; caregivers: string[] },
) {
  return deploy(server, source, wasmHash, [
    new Address(params.admin).toScVal(),
    new Address(params.program).toScVal(),
    xdr.ScVal.scvVec(params.caregivers.map((c) => new Address(c).toScVal())),
  ]);
}

/** How long a caregiver's tap stays valid, in ledgers (about 8 minutes). */
const AUTH_VALID_LEDGERS = 100;

export interface DelegatedCall {
  program: string;
  method: "record_visit_for" | "pass_audit_for";
  args: xdr.ScVal[];
  /** The patient's `patient_account`. */
  account: string;
  /** The caregiver's `card_account`. */
  caregiver: string;
  /** Classic accounts that also authorize the call (the auditor, for `pass_audit_for`). */
  cosigners?: Keypair[];
}

export interface PendingDelegatedCall {
  /** The 32-byte payload the caregiver's card signs as its WebAuthn challenge. */
  payload: Uint8Array;
  /** Completes the authorization with the card's assertion and returns the relayer-signed transaction. */
  finish(tap: CardSignature): Promise<Transaction>;
}

export function simulationFailure(sim: rpc.Api.SimulateTransactionResponse): TxError | undefined {
  if (!rpc.Api.isSimulationError(sim)) return undefined;
  const detail = simulationErrorText(sim);
  return new TxError(`simulation failed: ${sim.error}`, undefined, decodeError(detail));
}

export function credentialAddress(entry: xdr.SorobanAuthorizationEntry): string | undefined {
  const credentials = entry.credentials;
  if (credentials.type === "sorobanCredentialsAddress") return Address.fromScAddress(credentials.address.address).toString();
  if (credentials.type === "sorobanCredentialsAddressV2") return Address.fromScAddress(credentials.addressV2.address).toString();
  return undefined;
}

/**
 * Starts a relayer-paid call to `program.method(args)` that the patient's
 * account authorizes through the caregiver's card:
 * 1. simulate to get the account's authorization entry;
 * 2. wrap it with the caregiver's card account as its delegate (CAP-71) and
 *    compute the payload the card must sign.
 * `finish` then:
 * 3. writes the card's assertion as the delegate's signature;
 * 4. simulates again with the signed entries (now `__check_auth` runs, so the
 *    footprint covers both accounts), assembles and signs as the relayer.
 */
export async function beginDelegated(server: rpc.Server, relayer: Keypair, call: DelegatedCall): Promise<PendingDelegatedCall> {
  const sequence = (await server.getAccount(relayer.publicKey())).sequenceNumber();
  // `build()` advances the account's sequence, so every build starts from a fresh copy.
  const build = (auth?: xdr.SorobanAuthorizationEntry[]) =>
    new TransactionBuilder(new Account(relayer.publicKey(), sequence), {
      fee: BASE_FEE,
      networkPassphrase: TESTNET.networkPassphrase,
    })
      .addOperation(Operation.invokeContractFunction({ contract: call.program, function: call.method, args: call.args, auth }))
      .setTimeout(300)
      .build();

  const recorded = await server.simulateTransaction(build());
  const failed = simulationFailure(recorded);
  if (failed) throw failed;
  const success = recorded as rpc.Api.SimulateTransactionSuccessResponse;
  const entries = success.result?.auth ?? [];
  const validUntil = success.latestLedger + AUTH_VALID_LEDGERS;

  const own = entries.find((e) => credentialAddress(e) === call.account);
  if (!own) throw new Error(`simulation asked nothing of the patient account ${call.account}`);
  const wrapped = buildWithDelegatesEntry({ entry: own, validUntilLedgerSeq: validUntil, delegates: [{ address: call.caregiver }] });
  const payload = hash(buildAuthorizationEntryPreimage(wrapped, validUntil, TESTNET.networkPassphrase).toXdr());

  const finish = async (tap: CardSignature): Promise<Transaction> => {
    const signed: xdr.SorobanAuthorizationEntry[] = [];
    for (const entry of entries) {
      if (entry === own) {
        signed.push(
          await authorizeEntry(
            wrapped,
            async (_preimage, signedPayload) => {
              if (!Buffer.from(signedPayload).equals(Buffer.from(payload))) throw new Error("authorization payload changed");
              return { signatureScVal: cardSignatureScVal(tap) };
            },
            validUntil,
            TESTNET.networkPassphrase,
            call.caregiver,
          ),
        );
        continue;
      }
      const address = credentialAddress(entry);
      const cosigner = call.cosigners?.find((k) => k.publicKey() === address);
      if (!cosigner) throw new Error(`no signer for the authorization of ${address ?? entry.credentials.type}`);
      signed.push(await authorizeEntry(entry, cosigner, validUntil, TESTNET.networkPassphrase));
    }
    const raw = build(signed);
    const enforced = await server.simulateTransaction(raw);
    const refused = simulationFailure(enforced);
    if (refused) throw refused;
    const tx = rpc.assembleTransaction(raw, enforced).build();
    tx.sign(relayer);
    return tx;
  };
  return { payload: Uint8Array.from(payload), finish };
}

/** Runs a delegated call end to end with a card that can sign on the spot (a software authenticator). */
export async function prepareDelegated(
  server: rpc.Server,
  relayer: Keypair,
  call: DelegatedCall & { tap: (payload: Uint8Array) => Promise<CardSignature> },
): Promise<{ tx: Transaction; payload: Uint8Array }> {
  const pending = await beginDelegated(server, relayer, call);
  return { tx: await pending.finish(await call.tap(pending.payload)), payload: pending.payload };
}

/** Prepares, signs and submits a delegated call. */
export async function submitDelegated(
  server: rpc.Server,
  relayer: Keypair,
  call: DelegatedCall & { tap: (payload: Uint8Array) => Promise<CardSignature> },
) {
  const { tx, payload } = await prepareDelegated(server, relayer, call);
  return { ...(await submit(server, tx)), payload, prepared: tx };
}
