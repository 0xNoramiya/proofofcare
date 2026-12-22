// Browser test of the web flow with Chrome's virtual authenticator. Drives the
// real UI against the running console server (`make dev`) on Stellar testnet,
// once per transport: enroll, paid visit, replay, the held share (audit tap or
// settlement after the window) and an outcome bonus.
//
//   nfc  an NFC card tapped on Android: U2F protocol, NFC transport, phone viewport
//   usb  a USB security key such as a YubiKey: CTAP2 over USB, desktop viewport
//
// Neither has user verification, matching a card or key with no PIN set.
//
// Then a caregiver run (USB key, desktop): a patient enrolled with a
// caregiver's key, a visit and replay, and the audit tap if the visit is drawn.
//
// Then the guided demo with a test card, in a browser with no authenticator:
// enroll, paid visit, replay, and the audit tap or the settlement.
//
//   npm run e2e                         (server must be running on BASE_URL)
//   E2E_TRANSPORTS=usb npm run e2e      (one transport only)
//   E2E_CAREGIVER=0 npm run e2e         (skip the caregiver run)
//   E2E_DEMO=0 npm run e2e              (skip the guided demo)
//   E2E_SCREENSHOTS=0 npm run e2e       (leave docs/screenshots/ as it is)
//
// Screenshots of the first transport go to docs/screenshots/.
import { mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { type Browser, type Page, chromium, devices } from "playwright";

const BASE_URL = process.env.BASE_URL ?? "http://localhost:8787";
const SHOTS = fileURLToPath(new URL("../../docs/screenshots/", import.meta.url));

type Transport = "nfc" | "usb";

const PROFILES: Record<Transport, { device: string; protocol: "u2f" | "ctap2"; description: string }> = {
  nfc: { device: "Pixel 7", protocol: "u2f", description: "U2F over NFC, Pixel 7 viewport" },
  usb: { device: "Desktop Chrome", protocol: "ctap2", description: "CTAP2 over USB, desktop viewport" },
};

function parseTransports(): Transport[] {
  const list = (process.env.E2E_TRANSPORTS ?? "nfc,usb").split(",").map((t) => t.trim()).filter(Boolean);
  for (const t of list) {
    if (t !== "nfc" && t !== "usb") throw new Error(`E2E_TRANSPORTS: unknown transport "${t}" (use nfc, usb)`);
  }
  return list as Transport[];
}

function check(transport: Transport, name: string, ok: boolean, detail = ""): void {
  console.log(`  ${ok ? "PASS" : "FAIL"}  [${transport}] ${name}${detail ? `: ${detail}` : ""}`);
  if (!ok) process.exitCode = 1;
}

/** This patient's own row: on a shared console another visit can be newer. */
function payoutRow(page: Page, label: string) {
  return page.locator(".payout", { has: page.locator(".choice-label", { hasText: new RegExp(`^${label}$`) }) }).first();
}

async function runFlow(browser: Browser, transport: Transport, screenshots: boolean): Promise<void> {
  const profile = PROFILES[transport];
  const context = await browser.newContext({ ...devices[profile.device], baseURL: BASE_URL });
  const page = await context.newPage();
  const shot = async (name: string) => {
    if (!screenshots || process.env.E2E_SCREENSHOTS === "0") return;
    // Taller than the screen, but without the phone menu, which is fixed to
    // the bottom of the screen and would cover the middle of the picture.
    const { width, height } = await page.evaluate(() => document.body.getBoundingClientRect());
    await page.screenshot({
      path: `${SHOTS}${name}.png`,
      fullPage: true,
      clip: { x: 0, y: 0, width, height: Math.min(height, 1000) },
      style: profile.device === "Desktop Chrome" ? "" : ".desk-nav { visibility: hidden !important; }",
    });
  };

  const cdp = await context.newCDPSession(page);
  await cdp.send("WebAuthn.enable", { enableUI: false });
  const { authenticatorId } = await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: {
      protocol: profile.protocol,
      transport,
      hasResidentKey: profile.protocol === "ctap2",
      hasUserVerification: false,
      isUserVerified: false,
      automaticPresenceSimulation: true,
    },
  });
  console.log(`\n[${transport}] virtual authenticator ${authenticatorId}: ${profile.description}`);

  // Enroll a card or key.
  await page.goto("/#/enroll");
  await page.getByRole("button", { name: /Enroll a new card/ }).click();
  const enrolled = page.getByText(/^Enrolled as Patient/);
  await enrolled.waitFor({ timeout: 90_000 });
  const label = (await enrolled.textContent())?.replace("Enrolled as ", "") ?? "";
  check(transport, "enrolled on-chain", label.startsWith("Patient"), label);
  await shot("enroll");

  // Visit: pick the new patient and tap.
  await page.goto("/#/visit");
  await page.getByRole("radio", { name: new RegExp(`^${label}\\b`) }).check();
  await shot("visit");
  await page.getByRole("button", { name: /Tap patient card/ }).click();
  const paid = page.getByRole("heading", { name: /^Paid / });
  await paid.waitFor({ timeout: 90_000 });
  check(transport, "result page shows the payment", true, (await paid.textContent()) ?? "");
  const balances = (await page.locator(".facts dd.num").textContent()) ?? "";
  const tx = await page.locator(".facts a").getAttribute("href");
  check(transport, "kader balance changed", /→/.test(balances), balances);
  check(transport, "transaction link present", Boolean(tx?.includes("/tx/")), tx ?? "");
  await shot("paid");

  // Replay the same signature.
  await page.getByRole("button", { name: /Replay this signature/ }).click();
  const rejected = page.getByText(/^Rejected: /);
  await rejected.waitFor({ timeout: 90_000 });
  const rejection = (await rejected.textContent()) ?? "";
  check(transport, "replay rejected with NonceUsed", rejection.includes("NonceUsed"), rejection);
  const failedTx = await page.locator(".rejected a").getAttribute("href").catch(() => null);
  check(transport, "failed replay transaction on-chain", Boolean(failedTx?.includes("/tx/")), failedTx ?? "");
  await shot("replay");

  // The held share: audited visits need a second tap for the auditor; the
  // rest can be settled by anyone once the audit window ends.
  const drawn = (await page.locator(".facts dd[data-audit]").getAttribute("data-audit")) === "drawn";
  await page.getByRole("link", { name: /Payouts and audits/ }).click();
  const row = payoutRow(page, label);
  await row.waitFor({ timeout: 30_000 });
  // The grants panel loads separately; wait for it so screenshots show it filled.
  await page.locator(".grant-address").first().waitFor({ timeout: 30_000 });
  check(transport, "payout listed for this patient", (await row.locator(".choice-label").textContent()) === label, label);
  if (drawn) {
    check(transport, "visit drawn for audit", (await row.getAttribute("data-status")) === "audit");
    await shot("audit");
    await row.getByRole("button", { name: /Patient taps for the auditor/ }).click();
    const passed = row.getByText(/^Audit passed: released /);
    await passed.waitFor({ timeout: 90_000 });
    check(transport, "possession check releases the held share", true, (await passed.textContent()) ?? "");
  } else {
    check(transport, "visit not drawn: held until the window ends", (await row.getAttribute("data-status")) === "held");
    await shot("audit");
    const settle = row.getByRole("button", { name: /Settle/ });
    check(transport, "settle disabled during the window", await settle.isDisabled());
    await settle.waitFor({ state: "visible" });
    await page.waitForFunction(
      (el) => !(el as HTMLButtonElement).disabled,
      await settle.elementHandle(),
      { timeout: 200_000 },
    );
    await settle.click();
    const released = row.getByText(/^Released .* to the kader/);
    await released.waitFor({ timeout: 90_000 });
    check(transport, "anyone settles the held share after the window", true, (await released.textContent()) ?? "");
  }
  check(transport, "payout row shows Released", (await row.getAttribute("data-status")) === "Released");
  const grantAddress = page.locator(".grant-address").first();
  const w = (await grantAddress.textContent()) ?? "";
  check(transport, "grants listed with muxed contract deposit addresses", w.startsWith("W"), `${w.slice(0, 12)}…`);
  await shot("payouts");

  // A clinician attests the outcome: one-time bonus to the kader.
  await page.getByRole("link", { name: /^Outcomes/ }).click();
  const patientRow = page.locator(".payout", { has: page.locator(".choice-label", { hasText: new RegExp(`^${label}$`) }) });
  await patientRow.getByRole("button", { name: /^Cured/ }).click();
  await page.getByRole("button", { name: "Confirm outcome" }).click();
  const bonus = patientRow.getByText(/^Bonus paid: /);
  await bonus.waitFor({ timeout: 90_000 });
  check(transport, "clinician attestation pays the bonus", true, (await bonus.textContent()) ?? "");
  await shot("outcome");

  const { credentials } = await cdp.send("WebAuthn.getCredentials", { authenticatorId });
  console.log(`  [${transport}] authenticator holds ${credentials.length} credential(s), signCount ${credentials[0]?.signCount}`);
  await context.close();
}

/** A patient enrolled with a caregiver's key: the caregiver taps for visits and audits. */
async function runCaregiverFlow(browser: Browser): Promise<void> {
  const tag = "usb";
  const name = "caregiver";
  const report = (what: string, ok: boolean, detail = "") => check(tag, `${name}: ${what}`, ok, detail);
  const context = await browser.newContext({ ...devices["Desktop Chrome"], baseURL: BASE_URL });
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await cdp.send("WebAuthn.enable", { enableUI: false });
  const { authenticatorId } = await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: {
      protocol: "ctap2",
      transport: "usb",
      hasResidentKey: true,
      hasUserVerification: false,
      isUserVerified: false,
      automaticPresenceSimulation: true,
    },
  });
  console.log(`\n[caregiver] virtual authenticator ${authenticatorId}: the caregiver's USB key`);

  await page.goto("/#/enroll");
  await page.getByRole("button", { name: /Enroll with a caregiver’s card/ }).click();
  const enrolled = page.getByText(/^Enrolled as Patient/);
  await enrolled.waitFor({ timeout: 180_000 });
  const label = (await enrolled.textContent())?.replace("Enrolled as ", "") ?? "";
  const accounts = await page.locator(".success a[href*='/contract/']").count();
  report("enrolled with a patient account and a caregiver card account", accounts === 2, label);

  await page.goto("/#/visit");
  const choice = page.getByRole("radio", { name: new RegExp(`^${label}\\b`) });
  await choice.check();
  report("patient is marked as tapped for by a caregiver", (await page.locator(".choice", { has: choice }).locator(".via").count()) === 1);
  await page.getByRole("button", { name: /Tap patient card/ }).click();
  const paid = page.getByRole("heading", { name: /^Paid / });
  await paid.waitFor({ timeout: 120_000 });
  report("the caregiver's tap pays the visit", true, (await paid.textContent()) ?? "");
  const balances = (await page.locator(".facts dd.num").textContent()) ?? "";
  report("kader balance changed", /→/.test(balances), balances);

  await page.getByRole("button", { name: /Replay this signature/ }).click();
  const rejected = page.getByText(/^Rejected: /);
  await rejected.waitFor({ timeout: 90_000 });
  const rejection = (await rejected.textContent()) ?? "";
  report("replay rejected with NonceUsed", rejection.includes("NonceUsed"), rejection);

  const drawn = (await page.locator(".facts dd[data-audit]").getAttribute("data-audit")) === "drawn";
  await page.getByRole("link", { name: /Payouts and audits/ }).click();
  const row = payoutRow(page, label);
  await row.waitFor({ timeout: 30_000 });
  if (drawn) {
    await row.getByRole("button", { name: /Patient taps for the auditor/ }).click();
    const passed = row.getByText(/^Audit passed: released /);
    await passed.waitFor({ timeout: 120_000 });
    report("the caregiver's tap passes the audit", true, (await passed.textContent()) ?? "");
    report("payout row shows Released", (await row.getAttribute("data-status")) === "Released");
  } else {
    report("visit not drawn: held until the window ends", (await row.getAttribute("data-status")) === "held");
  }

  await page.getByRole("link", { name: /^Outcomes/ }).click();
  const patientRow = payoutRow(page, label);
  await patientRow.getByRole("button", { name: /^Cured/ }).click();
  await page.getByRole("button", { name: "Confirm outcome" }).click();
  const bonus = patientRow.getByText(/^Bonus paid: /);
  await bonus.waitFor({ timeout: 90_000 });
  report("clinician attestation pays the bonus", true, (await bonus.textContent()) ?? "");
  await context.close();
}

/** The guided demo: a visitor without a card or key, and no authenticator in the browser. */
async function runDemoFlow(browser: Browser): Promise<void> {
  const report = (name: string, ok: boolean, detail = "") => {
    console.log(`  ${ok ? "PASS" : "FAIL"}  [demo] ${name}${detail ? `: ${detail}` : ""}`);
    if (!ok) process.exitCode = 1;
  };
  const context = await browser.newContext({ ...devices["Pixel 7"], baseURL: BASE_URL });
  const page = await context.newPage();
  const heading = (name: string) => page.getByRole("heading", { name, exact: true });
  const step = (does: string) => page.locator(`.demo-actions [data-do="${does}"]`);
  const lastLink = async () => (await page.locator(".demo-content a.external").last().getAttribute("href")) ?? "";
  console.log("\n[demo] guided demo with a test card, no authenticator");

  await page.goto("/#/demo");
  await step("tap").click();
  await heading("What did the tap prove?").waitFor({ timeout: 120_000 });
  report("a test card enrolls and its tap pays a visit", (await lastLink()).includes("/tx/"), await lastLink());
  await step("replay").click();
  const note = page.locator(".replay-note");
  await note.waitFor({ timeout: 90_000 });
  report("the same signature is refused", ((await note.textContent()) ?? "").includes("NonceUsed"), (await note.textContent()) ?? "");
  await step("next").click();
  const drawn = await page.getByText("This one was drawn.").isVisible();
  await step("next").click();
  if (drawn) {
    await step("tap").click();
  } else {
    await page.waitForFunction(
      () => !document.querySelector<HTMLButtonElement>('[data-do="settle"]')?.disabled,
      undefined,
      { timeout: 200_000 },
    );
    await step("settle").click();
  }
  await heading("The full share is paid.").waitFor({ timeout: 90_000 });
  report(drawn ? "a second tap passes the audit" : "the rest is released after the window", true, await lastLink());
  await context.close();
}

async function main(): Promise<void> {
  const transports = parseTransports();
  mkdirSync(SHOTS, { recursive: true });
  const browser = await chromium.launch();
  try {
    for (const [i, transport] of transports.entries()) {
      await runFlow(browser, transport, i === 0);
    }
    if (process.env.E2E_CAREGIVER !== "0") await runCaregiverFlow(browser);
    if (process.env.E2E_DEMO !== "0") await runDemoFlow(browser);
  } finally {
    await browser.close();
  }
  console.log(process.exitCode ? "\nE2E FAILED" : "\nE2E PASSED");
}

main().catch((err: unknown) => {
  console.error(err);
  console.error("E2E FAILED");
  process.exitCode = 1;
});
