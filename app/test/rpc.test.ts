import { describe, expect, it } from "vitest";
import { retryWhenBusy } from "../src/stellar.ts";

// What Stellar's public testnet RPC answered on 22 December 2026.
const busy = { code: -32004, message: "preflight queue full; retry later" };

function failing(times: number, error: unknown) {
  const state = { calls: 0 };
  const ask = async () => {
    state.calls++;
    if (state.calls <= times) throw error;
    return "simulated";
  };
  return { state, ask };
}

describe("retryWhenBusy", () => {
  it("asks again while the RPC's queue is full", async () => {
    const { state, ask } = failing(2, busy);
    expect(await retryWhenBusy(ask, [1, 1, 1])).toBe("simulated");
    expect(state.calls).toBe(3);
  });

  it("gives up after the last wait and reports the RPC's own error", async () => {
    const { state, ask } = failing(9, busy);
    await expect(retryWhenBusy(ask, [1, 1])).rejects.toBe(busy);
    expect(state.calls).toBe(3);
  });

  it("does not repeat any other failure", async () => {
    const refused = new Error("HostError: Error(Contract, #3)");
    const { state, ask } = failing(1, refused);
    await expect(retryWhenBusy(ask, [1, 1])).rejects.toBe(refused);
    expect(state.calls).toBe(1);
  });
});
