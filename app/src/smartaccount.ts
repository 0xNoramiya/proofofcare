/**
 * The program's admin as an OpenZeppelin smart account (stellar-accounts
 * 0.8.0), the account Smart Account Kit deploys, with context rules.
 *
 * The account runs the kit's canonical testnet build (Wasm c514d35e…) and
 * authenticates Ed25519 keys through the kit's Ed25519 verifier contract. A
 * program holder's key is the default rule's signer. An "Enrollment desk"
 * rule, scoped to one program and limited by this repo's function_allowlist
 * policy, lets a Puskesmas officer's key call `enroll` and `enroll_account`
 * and nothing else until the rule expires.
 *
 * Calls on the program are signed with the kit's `signAuthEntryWithSigners`.
 * Changes to the account itself (adding a rule) are signed here from the kit's
 * digest and signer encoding, because that helper refuses account changes.
 */
import { randomBytes } from "node:crypto";
import {
  Account,
  Address,
  BASE_FEE,
  Keypair,
  Operation,
  TransactionBuilder,
  authorizeEntry,
  contract,
  nativeToScVal,
  rpc,
  scValToNative,
  xdr,
} from "@stellar/stellar-sdk";
import {
  Ed25519Signer,
  KNOWN_AUTH_DIGEST_SCHEMES,
  computeEntryAuthDigest,
  signAuthEntryWithSigners,
  signerToScVal,
  type AuthDigestScheme,
} from "smart-account-kit";
import { credentialAddress, simulationFailure } from "./delegation.ts";
import { TESTNET, contractIdFromReturn, signToPay, submitOperation, type SignedTransaction } from "./stellar.ts";

/** Smart Account Kit's canonical testnet deployment of stellar-accounts 0.8.0. */
export const SMART_ACCOUNT = {
  wasmHash: "c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1",
  ed25519Verifier: "CAAVTMCBXEIBPR64EAASKFXERVPYFZA2JYP5A3BG6PESWEFUJX5IHKN4",
  webauthnVerifier: "CC7EKIHQP3TN4CARQDND6CEOY2UXLWWC2X5GHTD5NLAT7BG5GPZIOM3F",
} as const;

export const DEFAULT_RULE = 0;
const AUTH_VALID_LEDGERS = 100;

export function authDigestScheme(): AuthDigestScheme {
  const scheme = KNOWN_AUTH_DIGEST_SCHEMES[SMART_ACCOUNT.wasmHash];
  if (!scheme) throw new Error("Smart Account Kit has no digest scheme for the account Wasm");
  return scheme;
}

export const ed25519Signer = (keys: Keypair) => new Ed25519Signer(keys, SMART_ACCOUNT.ed25519Verifier);

export async function accountSpec(server: rpc.Server): Promise<contract.Spec> {
  const wasm = await server.getContractWasmByHash(Buffer.from(SMART_ACCOUNT.wasmHash, "hex"));
  return contract.Spec.fromWasm(wasm);
}

/** Deploys a smart account whose default rule needs every one of `signers`. */
export async function deploySmartAccount(server: rpc.Server, source: Keypair, signers: Ed25519Signer[]) {
  const spec = await accountSpec(server);
  const out = await submitOperation(
    server,
    source,
    Operation.createCustomContract({
      address: new Address(source.publicKey()),
      wasmHash: Buffer.from(SMART_ACCOUNT.wasmHash, "hex"),
      salt: randomBytes(32),
      constructorArgs: spec.funcArgsToScVals("__constructor", {
        signers: signers.map((s) => s.signer),
        policies: new Map(),
      }),
    }),
    { soroban: true },
  );
  return { tx: out.hash, contractId: contractIdFromReturn(out.returnValue) };
}

/** The `AuthPayload` the account's `__check_auth` reads: rule IDs and one signature per signer. */
function authPayload(signatures: Array<[Ed25519Signer, Buffer]>, contextRuleIds: number[]): xdr.ScVal {
  const signers = signatures.map(
    ([signer, sig]) => new xdr.ScMapEntry({ key: signerToScVal(signer.signer), val: xdr.ScVal.scvBytes(sig) }),
  );
  return xdr.ScVal.scvMap([
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol("context_rule_ids"),
      val: xdr.ScVal.scvVec(contextRuleIds.map((id) => nativeToScVal(id, { type: "u32" }))),
    }),
    new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol("signers"), val: xdr.ScVal.scvMap(signers) }),
  ]);
}

export interface AccountCall {
  contractId: string;
  method: string;
  args: xdr.ScVal[];
}

/**
 * Builds a call that the smart account authorizes under `contextRuleIds`
 * with `signers`: simulate, sign the account's entry, simulate again with the
 * signatures (this runs `__check_auth`, its verifier and policies), assemble.
 * `source` is the transaction's source and signs it; it needs no role.
 */
export async function callAsAccount(
  server: rpc.Server,
  source: Keypair,
  call: AccountCall,
  account: string,
  signers: Ed25519Signer[],
  contextRuleIds: number[],
): Promise<SignedTransaction> {
  const sequence = (await server.getAccount(source.publicKey())).sequenceNumber();
  const build = (auth?: xdr.SorobanAuthorizationEntry[]) =>
    new TransactionBuilder(new Account(source.publicKey(), sequence), {
      fee: BASE_FEE,
      networkPassphrase: TESTNET.networkPassphrase,
    })
      .addOperation(Operation.invokeContractFunction({ contract: call.contractId, function: call.method, args: call.args, auth }))
      .setTimeout(300)
      .build();

  const recorded = await server.simulateTransaction(build());
  const failed = simulationFailure(recorded);
  if (failed) throw failed;
  const success = recorded as rpc.Api.SimulateTransactionSuccessResponse;
  const validUntil = success.latestLedger + AUTH_VALID_LEDGERS;
  const scheme = authDigestScheme();

  const signed: xdr.SorobanAuthorizationEntry[] = [];
  for (const entry of success.result?.auth ?? []) {
    if (credentialAddress(entry) !== account) throw new Error(`unexpected authorization for ${credentialAddress(entry)}`);
    if (call.contractId !== account) {
      signed.push(
        await signAuthEntryWithSigners(entry, signers, {
          networkPassphrase: TESTNET.networkPassphrase,
          authDigestScheme: scheme,
          contextRuleIds,
          expiration: validUntil,
        }),
      );
      continue;
    }
    // A change to the account itself: the kit's sign-only helper refuses it.
    const { authDigest, signaturePayload } = computeEntryAuthDigest(
      TESTNET.networkPassphrase,
      entry,
      validUntil,
      contextRuleIds,
      scheme,
    );
    signed.push(
      await authorizeEntry(
        entry,
        async (_preimage, payload) => {
          if (!Buffer.from(payload).equals(Buffer.from(signaturePayload))) throw new Error("authorization payload changed");
          const signatures = signers.map((s): [Ed25519Signer, Buffer] => [s, s.signAuthDigest(authDigest)]);
          return { signatureScVal: authPayload(signatures, contextRuleIds) };
        },
        validUntil,
        TESTNET.networkPassphrase,
        account,
      ),
    );
  }
  const raw = build(signed);
  const enforced = await server.simulateTransaction(raw);
  const refused = simulationFailure(enforced);
  if (refused) throw refused;
  return signToPay(server, rpc.assembleTransaction(raw, enforced).build(), source);
}

/** Install parameters of the function_allowlist policy. */
export function allowlistParams(functions: readonly string[]): xdr.ScVal {
  return xdr.ScVal.scvMap([
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol("functions"),
      val: xdr.ScVal.scvVec(functions.map((f) => xdr.ScVal.scvSymbol(f))),
    }),
  ]);
}

/** Deploys an instance of an uploaded function_allowlist policy (it has no constructor). */
export async function deployAllowlistPolicy(server: rpc.Server, source: Keypair, wasmHash: Buffer) {
  const out = await submitOperation(
    server,
    source,
    Operation.createCustomContract({ address: new Address(source.publicKey()), wasmHash, salt: randomBytes(32) }),
    { soroban: true },
  );
  return { tx: out.hash, contractId: contractIdFromReturn(out.returnValue) };
}

/** The `id` of the `ContextRule` that `add_context_rule` returns. */
export function ruleIdFromReturn(value: xdr.ScVal | undefined): number {
  const rule = value ? (scValToNative(value) as { id?: unknown }) : undefined;
  if (typeof rule?.id !== "number") throw new Error("add_context_rule returned no rule id");
  return rule.id;
}

/**
 * Adds a rule scoped to `rule.contract` whose signers may call only
 * `rule.functions` there, until ledger `rule.validUntil`. Signed by the
 * default rule's signers.
 */
export async function addAllowlistRule(
  server: rpc.Server,
  source: Keypair,
  account: string,
  holders: Ed25519Signer[],
  rule: { contract: string; name: string; validUntil: number; signers: Ed25519Signer[]; policy: string; functions: readonly string[] },
  send: (tx: SignedTransaction) => Promise<{ hash: string; returnValue?: xdr.ScVal }>,
) {
  const args = await contextRuleArgs(server, {
    contract: rule.contract,
    name: rule.name,
    validUntil: rule.validUntil,
    signers: rule.signers,
    policies: new Map([[rule.policy, allowlistParams(rule.functions)]]),
  });
  const tx = await callAsAccount(server, source, { contractId: account, method: "add_context_rule", args }, account, holders, [DEFAULT_RULE]);
  const out = await send(tx);
  return { tx: out.hash, ruleId: ruleIdFromReturn(out.returnValue) };
}

/** Arguments of the account's `add_context_rule` for a rule scoped to one contract. */
export async function contextRuleArgs(
  server: rpc.Server,
  rule: { contract: string; name: string; validUntil?: number; signers: Ed25519Signer[]; policies: Map<string, unknown> },
): Promise<xdr.ScVal[]> {
  const spec = await accountSpec(server);
  return spec.funcArgsToScVals("add_context_rule", {
    context_type: { tag: "CallContract", values: [rule.contract] },
    name: rule.name,
    valid_until: rule.validUntil,
    signers: rule.signers.map((s) => s.signer),
    policies: rule.policies,
  });
}
