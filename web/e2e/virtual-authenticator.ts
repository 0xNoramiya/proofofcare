// Browser test of the web flow with Chrome's virtual authenticator, configured
// like a FIDO2 card on Android: U2F protocol, NFC transport, no user
// verification, no resident keys. Drives the real UI against the running
// console server (`make dev`) on Stellar testnet.
//
//   npm run e2e            (server must be running on BASE_URL)
//
// Screenshots go to docs/screenshots/.
import { mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { chromium, devices } from "playwright";

const BASE_URL = process.env.BASE_URL ?? "http://localhost:8787";
const SHOTS = fileURLToPath(new URL("../../docs/screenshots/", import.meta.url));

function check(name: string, ok: boolean, detail = ""): void {
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${detail ? `: ${detail}` : ""}`);
  if (!ok) process.exitCode = 1;
}

async function main(): Promise<void> {
  mkdirSync(SHOTS, { recursive: true });
  const browser = await chromium.launch();
  const context = await browser.newContext({ ...devices["Pixel 7"], baseURL: BASE_URL });
  const page = await context.newPage();

  const cdp = await context.newCDPSession(page);
  await cdp.send("WebAuthn.enable", { enableUI: false });
  const { authenticatorId } = await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: {
      protocol: "u2f",
      transport: "nfc",
      hasResidentKey: false,
      hasUserVerification: false,
      isUserVerified: false,
      automaticPresenceSimulation: true,
    },
  });
  console.log(`virtual authenticator ${authenticatorId} (u2f, nfc) on ${BASE_URL}`);

  // Enroll a card.
  await page.goto("/#/enroll");
  await page.getByRole("button", { name: /Enroll a new card/ }).click();
  const enrolled = page.getByText(/^Enrolled as Patient/);
  await enrolled.waitFor({ timeout: 90_000 });
  const label = (await enrolled.textContent())?.replace("Enrolled as ", "") ?? "";
  check("card enrolled on-chain", label.startsWith("Patient"), label);
  await page.screenshot({ path: `${SHOTS}enroll.png`, fullPage: true });

  // Visit: pick the new patient and tap.
  await page.goto("/#/visit");
  await page.getByRole("radio", { name: new RegExp(label) }).check();
  await page.screenshot({ path: `${SHOTS}visit.png`, fullPage: true });
  await page.getByRole("button", { name: /Tap patient card/ }).click();
  const paid = page.getByRole("heading", { name: /^Paid / });
  await paid.waitFor({ timeout: 90_000 });
  check("result page shows the payment", true, (await paid.textContent()) ?? "");
  const balances = (await page.locator(".facts dd.num").textContent()) ?? "";
  const tx = await page.locator(".facts a").getAttribute("href");
  check("kader balance changed", /→/.test(balances), balances);
  check("transaction link present", Boolean(tx?.includes("/tx/")), tx ?? "");
  await page.screenshot({ path: `${SHOTS}paid.png`, fullPage: true });

  // Replay the same signature.
  await page.getByRole("button", { name: /Replay this signature/ }).click();
  const rejected = page.getByText(/^Rejected: /);
  await rejected.waitFor({ timeout: 90_000 });
  const rejection = (await rejected.textContent()) ?? "";
  check("replay rejected with NonceUsed", rejection.includes("NonceUsed"), rejection);
  const failedTx = await page.locator(".rejected a").getAttribute("href").catch(() => null);
  check("failed replay transaction on-chain", Boolean(failedTx?.includes("/tx/")), failedTx ?? "");
  await page.screenshot({ path: `${SHOTS}replay.png`, fullPage: true });

  const { credentials } = await cdp.send("WebAuthn.getCredentials", { authenticatorId });
  console.log(`  authenticator holds ${credentials.length} credential(s), signCount ${credentials[0]?.signCount}`);
  await browser.close();
  console.log(process.exitCode ? "E2E FAILED" : "E2E PASSED");
}

main().catch((err: unknown) => {
  console.error(err);
  console.error("E2E FAILED");
  process.exitCode = 1;
});
