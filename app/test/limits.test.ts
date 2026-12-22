import { describe, expect, it } from "vitest";
import { dailyBudget, queue, rateLimit } from "../src/limits.ts";

describe("queue", () => {
  it("runs overlapping tasks one at a time, in order", async () => {
    const run = queue();
    const log: string[] = [];
    const task = (name: string, ms: number) => () =>
      new Promise<string>((resolve) => {
        log.push(`${name} starts`);
        setTimeout(() => {
          log.push(`${name} ends`);
          resolve(name);
        }, ms);
      });
    expect(await Promise.all([run(task("a", 20)), run(task("b", 1))])).toEqual(["a", "b"]);
    expect(log).toEqual(["a starts", "a ends", "b starts", "b ends"]);
  });

  it("continues after a task that fails, and reports the failure to its caller only", async () => {
    const run = queue();
    const failed = run(() => Promise.reject(new Error("refused")));
    const next = run(() => Promise.resolve("paid"));
    await expect(failed).rejects.toThrow("refused");
    expect(await next).toBe("paid");
  });
});

describe("rateLimit", () => {
  it("limits each key separately and starts over after the window", () => {
    let now = 0;
    const allow = rateLimit(2, 1000, () => now);
    expect([allow("a"), allow("a"), allow("a"), allow("b")]).toEqual([true, true, false, true]);
    now = 1000;
    expect(allow("a")).toBe(true);
  });
});

describe("dailyBudget", () => {
  it("starts over at 00:00 UTC", () => {
    let now = Date.UTC(2026, 11, 22, 23, 59);
    const budget = dailyBudget(1, () => now);
    expect(budget.left()).toBe(true);
    budget.spend();
    expect(budget.left()).toBe(false);
    now = Date.UTC(2026, 11, 23);
    expect(budget.left()).toBe(true);
  });
});
