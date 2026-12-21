import { Address, StrKey } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";
import { grantAddress, totalsByGrant } from "../src/grants.ts";

const PROGRAM = "CDWT7Q2WOE6BD4GYSYVQ7FVX44764RA57JW5Q3TPWUWH7PIQDZFZX73K";

describe("grant deposit addresses", () => {
  it("is the program's address muxed with the grant ID (a W address)", () => {
    const w = grantAddress(PROGRAM, 7n);
    expect(w.startsWith("W")).toBe(true);
    expect(StrKey.isValidMuxedContract(w)).toBe(true);
    const raw = StrKey.decodeMuxedContract(w);
    expect(StrKey.encodeContract(raw.subarray(0, 32))).toBe(PROGRAM);
    expect(new DataView(raw.buffer, raw.byteOffset).getBigUint64(32)).toBe(7n);
  });

  it("gives each grant its own address, and parses as a muxed contract address", () => {
    expect(grantAddress(PROGRAM, 1n)).not.toBe(grantAddress(PROGRAM, 2n));
    expect(Address.fromString(grantAddress(PROGRAM, 2n ** 64n - 1n)).toScAddress().type).toMatch(/[Mm]uxed[Cc]ontract/);
  });

  it("refuses IDs outside u64", () => {
    expect(() => grantAddress(PROGRAM, -1n)).toThrow(RangeError);
    expect(() => grantAddress(PROGRAM, 2n ** 64n)).toThrow(RangeError);
  });

  it("totals deposits per grant", () => {
    const base = { id: "", from: "G", txHash: "", ledger: 1 };
    const totals = totalsByGrant([
      { ...base, grantId: 1n, amount: 5n },
      { ...base, grantId: 2n, amount: 3n },
      { ...base, grantId: 1n, amount: 2n },
    ]);
    expect(totals.get(1n)).toBe(7n);
    expect(totals.get(2n)).toBe(3n);
  });
});
