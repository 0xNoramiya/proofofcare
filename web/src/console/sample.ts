import { ApiError, type api, type Patient, type OutcomeRow, type PayoutRow, type TxResult } from "../api.ts";
import recorded from "./snapshot.json";

// Local UI scenarios. Nothing here signs, contacts an endpoint or generates a transaction.
// The fixed quote and the read-only grant receipts come from the 21 Dec 2026 demo.
const { config, grants, upfront, bonus } = recorded;
const total = Number(config.quote);
const held = total - upfront;
const money = (value: number) => `${(value / 1e7).toFixed(7).replace(/\.?0+$/, "")} TUSD`;
const now = () => Math.floor(Date.now() / 1000);
const day = (seconds: number) => Math.floor(seconds / 86400);
const localTx = { txHash: "", explorerUrl: "" };
const pause = () => new Promise((resolve) => window.setTimeout(resolve, 280));

export function createSample(): typeof api {
  let balance = 0;
  const patients: Patient[] = [];
  const outcomes: OutcomeRow[] = [];
  const payouts: PayoutRow[] = [];
  const pending = new Map<string, string>();
  let sequence = 1;
  const nonce = () => `sample-${sequence++}`;

  function enroll(caregiver: boolean) {
    const n = String(patients.length + 1).padStart(3, "0");
    const label = `Patient ${n}`,
      handle = `PC-${n}`;
    patients.push({ label, handle, caregiver, credentialId: handle, enrollTx: "" });
    outcomes.push({ handle, label, visits: 0, outcome: null });
    return { ...localTx, handle, label };
  }
  function credit(amount: number) {
    const before = balance;
    balance += amount;
    return {
      kaderBalanceBefore: String(before),
      kaderBalanceAfter: String(balance),
      kaderBalanceBeforeDisplay: money(before),
      kaderBalanceAfterDisplay: money(balance),
    };
  }
  function addRow(label: string, audit: boolean, paid: number, status: PayoutRow["status"], id = nonce()) {
    const row = {
      label,
      nonce: id,
      txHash: "",
      upfrontDisplay: money(upfront),
      heldDisplay: money(held),
      status,
      audit,
      due: paid + config.auditWindow,
      paidAt: new Date(paid * 1000).toISOString(),
    };
    payouts.unshift(row);
    outcomes.find((o) => o.label === label)!.visits++;
    credit(status === "Released" ? total : upfront);
  }
  // Start with yesterday's closed records and an outstanding settlement.
  for (const withCaregiver of [false, true, false, false, true, false]) enroll(withCaregiver);
  addRow("Patient 001", true, now() - 172800, "Released");
  addRow("Patient 005", true, now() - 100000, "Failed");
  addRow("Patient 003", false, now() - 86400, "Released");
  addRow("Patient 004", false, now() - 3600, "Open");
  addRow("Patient 002", true, now() - 10, "Open");
  outcomes[0]!.outcome = 2;
  credit(bonus);
  let draw = true;

  async function resolve(id: string, action: "pass" | "fail" | "settle"): Promise<TxResult> {
    await pause();
    const row = payouts.find((p) => p.nonce === id);
    if (!row || row.status !== "Open" || (action === "settle" ? now() <= row.due : !row.audit || now() > row.due)) {
      throw new ApiError("NotSettleable", "Check the audit window.", 16);
    }
    const release = action === "pass" || (action === "settle" && !row.audit);
    row.status = release ? "Released" : "Failed";
    return { ...localTx, ...credit(release ? held : 0), status: row.status, amountDisplay: money(held) };
  }
  return {
    config: async () => config,
    patients: async () => structuredClone(patients),
    payouts: async () => ({ now: now(), payouts: structuredClone(payouts.slice(0, 20)) }),
    grants: async () => ({ grants }),
    outcomes: async () => structuredClone(outcomes),
    enroll: async (_card, _key, caregiver = false) => {
      await pause();
      return enroll(caregiver);
    },
    challenge: async (handle, service) => {
      const patient = patients.find((p) => p.handle === handle)!;
      const id = nonce();
      pending.set(id, patient.label);
      return {
        nonce: id,
        challenge: "",
        rpId: "",
        credentialId: "",
        caregiver: patient.caregiver,
        kader: config.kader,
        service,
      };
    },
    submit: async ({ nonce: id }) => {
      await pause();
      const label = pending.get(id);
      if (!label) throw new ApiError("NonceUsed", "Duplicate", 3);
      pending.delete(id);
      if (payouts.some((r) => r.label === label && day(Date.parse(r.paidAt) / 1000) === day(now()))) {
        throw new ApiError("DailyLimit", "One visit per UTC day.", 13);
      }
      const before = balance;
      addRow(label, draw, now(), "Open", id);
      draw = !draw;
      const row = payouts[0]!;
      return {
        ...row,
        ...localTx,
        patientLabel: label,
        kader: config.kader,
        tariffDisplay: config.tariffDisplay,
        totalDisplay: money(total),
        kaderBalanceBefore: String(before),
        kaderBalanceAfter: String(balance),
        kaderBalanceBeforeDisplay: money(before),
        kaderBalanceAfterDisplay: money(balance),
      };
    },
    replay: async () => {
      await pause();
      return { rejected: true, error: { name: "NonceUsed", code: 3, message: "Duplicate" } };
    },
    auditChallenge: async (id) => ({ nonce: id, challenge: "", rpId: "", credentialId: "", auditor: config.auditor }),
    passAudit: ({ nonce: id }) => resolve(id, "pass"),
    failAudit: (id) => resolve(id, "fail"),
    settle: (id) => resolve(id, "settle"),
    attest: async (handle, outcome) => {
      await pause();
      const entry = outcomes.find((o) => o.handle === handle)!;
      if (!entry.visits) throw new ApiError("NotEligible", "No paid visits", 20);
      if (entry.outcome) throw new ApiError("BonusAlreadyPaid", "Already paid", 19);
      entry.outcome = outcome;
      return { ...localTx, amountDisplay: money(bonus), ...credit(bonus) };
    },
  };
}
