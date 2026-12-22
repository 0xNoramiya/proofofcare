// Stands in for the console server in the local browser suite, so the suite
// needs no network. It keeps its records in memory and moves no money. Only the
// suite uses it: the site itself always talks to a real console server.
//
// It does check a test card's signature the way the contract does, because that
// code runs in the browser.
import { strict as assert } from "node:assert";
import { createHash, createPublicKey, randomBytes, verify } from "node:crypto";
import { readFileSync } from "node:fs";
import type { Page, Route } from "playwright";
import type { Grant, OutcomeRow, PayoutRow, Patient } from "../src/api.ts";

const snapshot = JSON.parse(readFileSync(new URL("snapshot.json", import.meta.url), "utf8")) as {
  config: Record<string, unknown> & { quote: string; auditWindow: number; kader: string; auditor: string; rpId: string };
  grants: Grant[];
  upfront: number;
  bonus: number;
};
const { config, grants, upfront, bonus } = snapshot;
const total = Number(config.quote);
const held = total - upfront;
const EXPLORER = "https://stellar.expert/explorer/testnet";
const money = (value: number) => `${(value / 1e7).toFixed(7).replace(/\.?0+$/, "")} TUSD`;
const sha256 = (data: Buffer) => createHash("sha256").update(data).digest();

class Refusal extends Error {
  constructor(
    readonly errorName: string,
    readonly code: number,
  ) {
    super(errorName);
  }
}

interface Card extends Patient {
  spki?: string;
  counter: number;
}

export async function fakeServer(page: Page, clock: () => number) {
  const now = () => Math.floor(clock() / 1000);
  const patients: Card[] = [];
  const outcomes: OutcomeRow[] = [];
  const payouts: PayoutRow[] = [];
  const challenges = new Map<string, { challenge: string; card: Card }>();
  const paidNonces = new Set<string>();
  let balance = 0;
  let draw = true;

  const sent = () => {
    const txHash = randomBytes(32).toString("hex");
    return { txHash, explorerUrl: `${EXPLORER}/tx/${txHash}` };
  };
  const credit = (amount: number) => {
    const before = balance;
    balance += amount;
    return {
      kaderBalanceBefore: String(before),
      kaderBalanceAfter: String(balance),
      kaderBalanceBeforeDisplay: money(before),
      kaderBalanceAfterDisplay: money(balance),
    };
  };
  const enroll = (key: Partial<Card>) => {
    const label = `Patient ${String.fromCharCode(65 + patients.length)}`;
    const handle = randomBytes(32).toString("hex");
    const { txHash, explorerUrl } = sent();
    const credentialId = key.credentialId ?? randomBytes(32).toString("base64url");
    patients.push({ caregiver: false, testCard: false, ...key, credentialId, label, handle, enrollTx: txHash, counter: 0 });
    outcomes.push({ handle, label, visits: 0, outcome: null });
    return { handle, label, txHash, explorerUrl };
  };
  const addVisit = (label: string, audit: boolean, paidAt: number, status: PayoutRow["status"], nonce: string) => {
    payouts.unshift({
      ...{ label, nonce, txHash: sent().txHash, status, audit },
      ...{ upfrontDisplay: money(upfront), heldDisplay: money(held) },
      due: paidAt + config.auditWindow,
      paidAt: new Date(paidAt * 1000).toISOString(),
    });
    outcomes.find((o) => o.label === label)!.visits++;
    return credit(status === "Released" ? total : upfront);
  };
  const challenge = (nonce: string, card: Card) => {
    const bytes = randomBytes(32).toString("base64url");
    challenges.set(nonce, { challenge: bytes, card });
    return { nonce, challenge: bytes, rpId: config.rpId, credentialId: card.credentialId, testCard: card.testCard };
  };
  const checkTap = (body: Record<string, string>) => {
    const { challenge, card } = challenges.get(body.nonce!)!;
    if (!card.testCard) return card;
    const authData = Buffer.from(body.authenticatorData!, "base64url");
    const clientData = Buffer.from(body.clientDataJSON!, "base64url");
    const key = createPublicKey({ key: Buffer.from(card.spki!, "base64url"), format: "der", type: "spki" });
    assert(authData.subarray(0, 32).equals(sha256(Buffer.from(config.rpId))), "RP ID hash");
    assert.equal(authData[32], 1, "user present");
    assert(authData.readUInt32BE(33) > card.counter, "the counter increases");
    card.counter = authData.readUInt32BE(33);
    assert(clientData.toString().startsWith(`{"type":"webauthn.get","challenge":"${challenge}"`), "client data");
    assert.equal(JSON.parse(clientData.toString()).origin, new URL(page.url()).origin);
    const signed = Buffer.concat([authData, sha256(clientData)]);
    assert(verify("sha256", signed, key, Buffer.from(body.signatureDer!, "base64url")), "signature");
    return card;
  };
  const close = (nonce: string, action: "pass" | "fail" | "settle") => {
    const row = payouts.find((p) => p.nonce === nonce)!;
    const open = now() <= row.due;
    if (row.status !== "Open" || (action === "settle" ? open : !row.audit || !open)) throw new Refusal("NotSettleable", 16);
    row.status = action === "pass" || (action === "settle" && !row.audit) ? "Released" : "Failed";
    return { ...sent(), status: row.status, amountDisplay: money(held), ...credit(row.status === "Released" ? held : 0) };
  };

  // Yesterday's closed records, and two open ones.
  for (const caregiver of [false, true, false, false, true, false]) enroll({ caregiver });
  const seed = (label: string, audit: boolean, ago: number, status: PayoutRow["status"]) =>
    addVisit(label, audit, now() - ago, status, randomBytes(16).toString("hex"));
  seed("Patient A", true, 172_800, "Released");
  seed("Patient E", true, 100_000, "Failed");
  seed("Patient C", false, 86_400, "Released");
  seed("Patient D", false, 3600, "Open");
  seed("Patient B", true, 10, "Open");
  outcomes[0]!.outcome = 2;
  credit(bonus);

  const routes: Record<string, (body: Record<string, string>) => unknown> = {
    config: () => config,
    patients: () => patients.map(({ spki: _, counter: __, ...patient }) => patient),
    payouts: () => ({ now: now(), payouts: payouts.slice(0, 20) }),
    grants: () => ({ grants }),
    outcomes: () => outcomes,
    enroll: (body) =>
      enroll({
        ...{ credentialId: body.credentialId!, spki: body.publicKeySpki! },
        ...{ caregiver: Boolean(body.caregiver), testCard: Boolean(body.testCard) },
      }),
    "visit/challenge": (body) => {
      const card = patients.find((p) => p.handle === body.patient)!;
      const request = challenge(randomBytes(16).toString("hex"), card);
      return { ...request, caregiver: card.caregiver, kader: config.kader, service: body.service };
    },
    "visit/submit": (body) => {
      const { label } = checkTap(body);
      const today = new Date(clock()).toISOString().slice(0, 10);
      if (payouts.some((p) => p.label === label && p.paidAt.startsWith(today))) throw new Refusal("DailyLimit", 13);
      const balances = addVisit(label, draw, now(), "Open", body.nonce!);
      draw = !draw;
      paidNonces.add(body.nonce!);
      const row = payouts[0]!;
      return {
        ...row,
        ...{ explorerUrl: `${EXPLORER}/tx/${row.txHash}`, now: now(), kader: config.kader, patientLabel: label },
        ...{ tariffDisplay: config.tariffDisplay, totalDisplay: money(total) },
        ...balances,
      };
    },
    "visit/replay": (body) => {
      assert(paidNonces.has(body.nonce!), "the visitor's own visit is replayed");
      return {
        rejected: true,
        error: { name: "NonceUsed", code: 3, message: "Duplicate" },
        onChain: { ...sent(), error: "NonceUsed" },
      };
    },
    "audit/challenge": (body) => {
      const row = payouts.find((p) => p.nonce === body.nonce)!;
      return { ...challenge(row.nonce, patients.find((p) => p.label === row.label)!), auditor: config.auditor };
    },
    "audit/pass": (body) => {
      checkTap(body);
      return close(body.nonce!, "pass");
    },
    "audit/fail": (body) => close(body.nonce!, "fail"),
    settle: (body) => close(body.nonce!, "settle"),
    outcome: (body) => {
      const row = outcomes.find((o) => o.handle === body.patient)!;
      if (!row.visits) throw new Refusal("NotEligible", 20);
      if (row.outcome) throw new Refusal("BonusAlreadyPaid", 19);
      row.outcome = Number(body.outcome);
      return { ...sent(), amountDisplay: money(bonus), ...credit(bonus) };
    },
  };
  const handler = async (route: Route) => {
    const name = new URL(route.request().url()).pathname.replace("/api/", "");
    const body = (route.request().method() === "POST" && route.request().postDataJSON()) || {};
    try {
      return await route.fulfill({ json: routes[name]!(body) });
    } catch (err) {
      if (!(err instanceof Refusal)) throw err;
      const error = { name: err.errorName, code: err.code, message: "" };
      return route.fulfill({ status: 422, json: { error } });
    }
  };
  await page.route("**/api/**", handler);
  return () => page.unroute("**/api/**", handler);
}
