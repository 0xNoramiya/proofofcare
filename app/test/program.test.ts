import { describe, expect, it } from "vitest";
import { fiatToToken, formatRupiah, rupiahPrice, splitPayout } from "../src/program.ts";

describe("rupiah price for the SEP-40 oracle", () => {
  it("is 10^14 / (rupiah per dollar), rounded down", () => {
    expect(rupiahPrice(18_420)).toBe(5_428_881_650n);
    expect(rupiahPrice(15_500)).toBe(6_451_612_903n);
  });

  it("keeps fractional rates exact", () => {
    expect(rupiahPrice(16_250.5)).toBe(6_153_656_810n);
  });

  it("rejects rates that are not positive numbers", () => {
    expect(() => rupiahPrice(0)).toThrow();
    expect(() => rupiahPrice(Number.NaN)).toThrow();
  });
});

describe("conversion matches the contract", () => {
  it("converts whole rupiah to TUSD stroops, rounding down", () => {
    // The contract tests use this price: Rp 50.000 is exactly 3 TUSD.
    expect(fiatToToken(50_000n, 6_000_000_000n)).toBe(30_000_000n);
    expect(fiatToToken(50_000n, 5_428_881_650n)).toBe(27_144_408n);
    expect(fiatToToken(100_000n, 5_428_881_650n)).toBe(54_288_816n);
  });

  it("splits like the contract: upfront rounds down, the rest is held", () => {
    expect(splitPayout(27_144_408n, 7_000)).toEqual({ upfront: 19_001_085n, held: 8_143_323n });
    expect(splitPayout(30_000_000n, 10_000)).toEqual({ upfront: 30_000_000n, held: 0n });
  });
});

describe("formatRupiah", () => {
  it("groups thousands with dots", () => {
    expect(formatRupiah(50_000n)).toBe("Rp 50.000");
    expect(formatRupiah(1_250_000n)).toBe("Rp 1.250.000");
    expect(formatRupiah(500n)).toBe("Rp 500");
  });
});
