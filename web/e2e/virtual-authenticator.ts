// Browser test of the web flow with Chrome's virtual authenticator. Drives the
// real UI against the running console server (`make dev`) on Stellar testnet,
// once per transport:
//
//   nfc  an NFC card tapped on Android: U2F protocol, NFC transport, phone viewport
//   usb  a USB security key such as a YubiKey: CTAP2 over USB, desktop viewport
//
// Neither has user verification, matching a card or key with no PIN set.
//
//   npm run e2e                         (server must be running on BASE_URL)
//   E2E_TRANSPORTS=usb npm run e2e      (one transport only)
//
// Screenshots of the first transport go to docs/screenshots/.
import { mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { type Browser, chromium, devices } from "playwright";

const BASE_URL = process.env.BASE_URL ?? "http://localhost:8787";
const SHOTS = fileURLToPath(new URL("../../docs/screenshots/", import.meta.url));

type Transport = "nfc" | "usb";

const PROFILES: Record<Transport, { device: string; protocol: "u2f" | "ctap2"; description: string }> = {
  nfc: { device: "Pixel 7", protocol: "u2f", description: "U2F over NFC, Pixel 7 viewport" },
  usb: { device: "Desktop Chrome", protocol: "ctap2", description: "CTAP2 over USB, desktop viewport" },
};

function parseTransports(): Transport[] {
  const list = (process.env.E2E_TRANSPORTS ?? "nfc,usb").split(",").map((t) => t.trim());
  for (const t of list) {
    if (t !== "nfc" && t !== "usb") throw new Error(`E2E_TRANSPORTS: unknown transport "${t}" (use nfc, usb)`);
  }
  return list as Transport[];
}

function check(transport: Transport, name: string, ok: boolean, detail = ""): void {
  console.log(`  ${ok ? "PASS" : "FAIL"}  [${transport}] ${name}${detail ? `: ${detail}` : ""}`);
  if (!ok) process.exitCode = 1;
}

async function runFlow(browser: Browser, transport: Transport, screenshots: boolean): Promise<void> {
  const profile = PROFILES[transport];
  const context = await browser.newContext({ ...devices[profile.device], baseURL: BASE_URL });
  const page = await context.newPage();
  const shot = async (name: string) => {
    if (screenshots) await page.screenshot({ path: `${SHOTS}${name}.png`, fullPage: true });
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

  const { credentials } = await cdp.send("WebAuthn.getCredentials", { authenticatorId });
  console.log(`  [${transport}] authenticator holds ${credentials.length} credential(s), signCount ${credentials[0]?.signCount}`);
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
