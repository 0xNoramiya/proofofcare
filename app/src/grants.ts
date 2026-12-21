// Per-grant deposit addresses (Protocol 30, muxed contract addresses). A
// grant's deposit address is the program's contract address with the grant ID
// attached (a W... address). A token transfer to it credits the program itself,
// and the token's `transfer` event carries the grant ID as `to_muxed_id`, so
// each grant's deposits can be totalled from public events.
import { Address, Keypair, Operation, StrKey, nativeToScVal, rpc, scValToNative, xdr } from "@stellar/stellar-sdk";
import { submitOperation, type TxOutcome } from "./stellar.ts";

/** The deposit address of a grant: the program's address muxed with the grant ID. */
export function grantAddress(programId: string, grantId: bigint): string {
  if (grantId < 0n || grantId >= 2n ** 64n) throw new RangeError("a grant ID is a u64");
  const raw = new Uint8Array(40);
  raw.set(StrKey.decodeContract(programId), 0);
  new DataView(raw.buffer).setBigUint64(32, grantId);
  return StrKey.encodeMuxedContract(raw);
}

/** A donor's token transfer to a grant's deposit address. The donor is the source and signer. */
export function depositToGrant(
  server: rpc.Server,
  donor: Keypair,
  tokenId: string,
  depositAddress: string,
  amount: bigint,
): Promise<TxOutcome> {
  return submitOperation(
    server,
    donor,
    Operation.invokeContractFunction({
      contract: tokenId,
      function: "transfer",
      args: [
        new Address(donor.publicKey()).toScVal(),
        Address.fromString(depositAddress).toScVal(),
        nativeToScVal(amount, { type: "i128" }),
      ],
    }),
    { soroban: true },
  );
}

export interface GrantDeposit {
  /** The RPC's ID of the transfer event. */
  id: string;
  grantId: bigint;
  from: string;
  amount: bigint;
  txHash: string;
  ledger: number;
}

/**
 * Deposits into `programId` tagged with a grant ID, from the token's
 * `transfer` events since `startLedger`. Untagged transfers (to the plain
 * contract address) are not grant deposits and are left out.
 */
export async function grantDeposits(
  server: rpc.Server,
  tokenId: string,
  programId: string,
  startLedger: number,
): Promise<GrantDeposit[]> {
  return (await scanGrantDeposits(server, tokenId, programId, startLedger)).deposits;
}

/** As `grantDeposits`, with the ledger the scan reached, so a later one can go on from there. */
export async function scanGrantDeposits(
  server: rpc.Server,
  tokenId: string,
  programId: string,
  startLedger: number,
): Promise<{ deposits: GrantDeposit[]; scannedTo: number }> {
  const topic = (v: xdr.ScVal) => v.toXDR("base64");
  const filter = {
    type: "contract" as const,
    contractIds: [tokenId],
    topics: [[topic(xdr.ScVal.scvSymbol("transfer")), "*", topic(new Address(programId).toScVal()), "*"]],
  };
  const deposits: GrantDeposit[] = [];
  let page = await server.getEvents({ startLedger, filters: [filter], limit: 200 });
  let previous = 0;
  for (;;) {
    for (const event of page.events) {
      const data = scValToNative(event.value) as unknown;
      if (!data || typeof data !== "object" || !("to_muxed_id" in data)) continue;
      const { amount, to_muxed_id: id } = data as { amount: bigint; to_muxed_id: bigint | number };
      deposits.push({
        id: event.id,
        grantId: BigInt(id),
        from: Address.fromScVal(event.topic[1]!).toString(),
        amount: BigInt(amount),
        txHash: event.txHash,
        ledger: event.ledger,
      });
    }
    // The RPC scans a limited ledger range per call, so a page can be empty
    // before the end. The cursor's high 32 bits are the ledger it reached.
    const reached = Number(BigInt(page.cursor.split("-")[0] ?? "0") >> 32n);
    const stalled = page.events.length === 0 && reached <= previous;
    if ((page.events.length < 200 && reached >= page.latestLedger) || stalled) return { deposits, scannedTo: reached };
    previous = reached;
    page = await server.getEvents({ cursor: page.cursor, filters: [filter], limit: 200 });
  }
}

/** Deposit totals per grant ID. */
export function totalsByGrant(deposits: GrantDeposit[]): Map<bigint, bigint> {
  const totals = new Map<bigint, bigint>();
  for (const d of deposits) totals.set(d.grantId, (totals.get(d.grantId) ?? 0n) + d.amount);
  return totals;
}
