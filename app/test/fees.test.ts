import {
  Account,
  BASE_FEE,
  FeeBumpTransaction,
  Keypair,
  Operation,
  SorobanDataBuilder,
  Transaction,
  TransactionBuilder,
  rpc,
  xdr,
} from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";
import { TESTNET, TxError, capResourceFee, signToPay, unwrapped } from "../src/stellar.ts";

const XLM = 10_000_000n;
const UINT32_MAX = 2n ** 32n - 1n;
const source = Keypair.random();
const contractId = "CBT7F3CCEI5TOP6ZHDA3L53SZQQRQDG4Z3EJY5DHOASHVXGA65LUAH2O";

/** A successful simulation at the given resource fee, as `rpc.Server` returns it. */
function simulationAt(fee: bigint) {
  return {
    _parsed: true,
    id: "1",
    latestLedger: 1,
    events: [],
    minResourceFee: fee.toString(),
    transactionData: new SorobanDataBuilder().setResources(1_000, 200, 300).setResourceFee(fee.toString()),
    result: { auth: [], retval: xdr.ScVal.scvVoid() },
  } as unknown as rpc.Api.SimulateTransactionSuccessResponse;
}

/** What the app builds from a simulation, before signing. */
function prepared(fee: bigint): Transaction {
  const raw = new TransactionBuilder(new Account(source.publicKey(), "41"), {
    fee: BASE_FEE,
    networkPassphrase: TESTNET.networkPassphrase,
  })
    .addOperation(Operation.invokeContractFunction({ contract: contractId, function: "config", args: [] }))
    .setTimeout(300)
    .build();
  return rpc.assembleTransaction(raw, capResourceFee(simulationAt(fee))).build();
}

const rpcAt = (fee: bigint) => {
  const state = { simulations: 0 };
  const simulateTransaction = async () => {
    state.simulations++;
    return capResourceFee(simulationAt(fee));
  };
  return { state, server: { simulateTransaction } };
};

function resourceFee(tx: Transaction): bigint {
  const envelope = tx.toEnvelope();
  if (envelope.type !== "envelopeTypeTx" || envelope.v1.tx.ext.type !== "sorobanData") throw new Error("not a contract call");
  return envelope.v1.tx.ext.sorobanData.resourceFee;
}

const signedBy = (tx: Transaction | FeeBumpTransaction, key: Keypair) => tx.signatures.some((s) => key.verify(tx.hash(), s.signature));

describe("signToPay", () => {
  it("signs a transaction as it is when the price fits its own fee field", async () => {
    const { state, server } = rpcAt(232n * XLM);
    const tx = await signToPay(server, prepared(232n * XLM), source);
    expect(tx).toBeInstanceOf(Transaction);
    expect(BigInt(tx.fee)).toBe(232n * XLM + BigInt(BASE_FEE));
    expect(signedBy(tx, source)).toBe(true);
    expect(state.simulations).toBe(0);
  });

  it("pays a higher price through a fee bump from the same account", async () => {
    const price = 700n * XLM;
    const before = prepared(price);
    expect(BigInt(before.fee)).toBe(UINT32_MAX);
    const extra = Keypair.random();
    const tx = await signToPay(rpcAt(price).server, before, source, [extra]);
    if (!(tx instanceof FeeBumpTransaction)) throw new Error("expected a fee bump");
    expect(tx.feeSource).toBe(source.publicKey());
    expect(BigInt(tx.fee)).toBe(price + 2n * BigInt(BASE_FEE));
    expect(signedBy(tx, source)).toBe(true);

    const inner = unwrapped(tx);
    expect(resourceFee(inner)).toBe(price);
    expect(signedBy(inner, source) && signedBy(inner, extra)).toBe(true);
    // Nothing but the fee changed.
    expect([inner.source, inner.sequence, inner.timeBounds]).toEqual([before.source, before.sequence, before.timeBounds]);
    expect(inner.operations).toEqual(before.operations);
  });

  it("still pays when the price falls back under the limit before signing", async () => {
    const tx = await signToPay(rpcAt(300n * XLM).server, prepared(700n * XLM), source);
    expect(resourceFee(unwrapped(tx))).toBe(300n * XLM);
    expect(BigInt(tx.fee)).toBe(300n * XLM + 2n * BigInt(BASE_FEE));
  });

  it("reports a refusal instead of paying for it", async () => {
    const refused = {
      _parsed: true,
      id: "1",
      latestLedger: 1,
      events: [],
      error: "HostError: Error(Contract, #3)",
    } as rpc.Api.SimulateTransactionErrorResponse;
    const refusing = { simulateTransaction: async () => refused };
    const failure = await signToPay(refusing, prepared(700n * XLM), source).catch((err: unknown) => err);
    expect(failure).toBeInstanceOf(TxError);
    expect((failure as TxError).decoded?.code).toBe(3);
  });
});
