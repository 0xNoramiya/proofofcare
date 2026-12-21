import { StrKey } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";
import { CCTP, contractBytes32, grantHookData, sampleMessage } from "../src/cctp.ts";
import { grantAddress } from "../src/grants.ts";

const PROGRAM = "CB2FMEMLZ4OJOOSZHPOH3ZFM5DWK2NKI7TD6S5P7BYY3BCDT7YDUF5ZP";
const RECEIVER = "CCZL5CDGXBTU2Z2JT2NXY24N6VPOBDZ6A7VHDPMWRNCXPKSCAENJZ4YL";

describe("CCTP hook data and messages", () => {
  it("lays out hook data like Circle's CctpForwarder: 24 zero bytes, version, length, strkey", () => {
    const address = grantAddress(PROGRAM, 7n);
    const hook = grantHookData(address);
    expect(hook.subarray(0, 24).every((b) => b === 0)).toBe(true);
    expect(hook.readUInt32BE(24)).toBe(0);
    expect(hook.readUInt32BE(28)).toBe(address.length);
    expect(hook.subarray(32).toString("ascii")).toBe(address);
  });

  it("builds hook data only for muxed contract addresses", () => {
    expect(() => grantHookData(PROGRAM)).toThrow(/not a muxed contract address/);
    expect(() => grantHookData("GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5")).toThrow();
  });

  it("puts the receiver in the 32-byte recipient slots", () => {
    expect(contractBytes32(RECEIVER)).toBe(`0x${Buffer.from(StrKey.decodeContract(RECEIVER)).toString("hex")}`);
    expect(contractBytes32(RECEIVER)).toHaveLength(66);
  });

  it("places fields of a sample message where the receiver and the transmitter read them", () => {
    const address = grantAddress(PROGRAM, 1n);
    const m = sampleMessage(RECEIVER, address, 1_000_000n);
    const receiver = Buffer.from(StrKey.decodeContract(RECEIVER));
    expect(m.readUInt32BE(4)).toBe(CCTP.arc.domain);
    expect(m.readUInt32BE(8)).toBe(CCTP.stellar.domain);
    expect(m.subarray(76, 108)).toEqual(Buffer.from(StrKey.decodeContract(CCTP.stellar.tokenMessengerMinter)));
    expect(m.subarray(108, 140)).toEqual(receiver);
    expect(m.subarray(148 + 36, 148 + 68)).toEqual(receiver);
    expect(m.subarray(148 + 228)).toEqual(grantHookData(address));
  });
});
