// Run against the built site only. Stop requests outside this process, including the API.
import { strict as assert } from "node:assert";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { preview } from "vite";

const shots = process.env.SHOTS;
const axe = process.env.AXE_SOURCE;
const errors: string[] = [];
let scans = 0;

async function check(page: Page, name: string, fullPage = false) {
  await page.evaluate(async () => {
    await document.fonts.ready;
  });
  await page.mouse.move(1, 1);
  const width = await page.evaluate(() => document.documentElement.scrollWidth);
  assert(width <= page.viewportSize()!.width + 1, `${name} overflows at ${width}px`);
  if (shots) {
    mkdirSync(shots, { recursive: true });
    await page.screenshot({ path: join(shots, name + ".png"), animations: "disabled", fullPage });
  }
  if (axe) {
    const issues = (await page.evaluate(
      `window.axe.run(document, {runOnly: {type:"tag", values:["wcag2a","wcag2aa","wcag21a","wcag21aa","wcag22aa"]}}).then(r=>r.violations.map(v=>[v.id, v.nodes.map(n=>n.target.join(" ")).join(", ")]))`,
    )) as string[][];
    for (const [rule, nodes] of issues) errors.push(`${name} ${rule} ${nodes}`);
    scans++;
  }
}

async function test(browser: Browser, origin: string, size: string, width: number, height: number) {
  const page = await browser.newPage({
    viewport: { width, height },
    timezoneId: "Asia/Makassar",
    isMobile: width < 1000,
    hasTouch: width < 1000,
    reducedMotion: "reduce",
  });
  const start = new Date("2026-12-22T02:15:00Z");
  await page.clock.setFixedTime(start);
  page.setDefaultTimeout(6_000);
  if (axe) await page.addInitScript({ path: axe });
  page.on("pageerror", (err) => errors.push(String(err)));
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin === origin && !url.pathname.startsWith("/api/")) return route.continue();
    errors.push("Unexpected request " + url.pathname);
    return route.abort();
  });
  const snap = (name: string, full = false) => check(page, `${size}-${name}`, full);
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const nav = (name: string) => page.locator(".desk-nav").getByRole("link", { name, exact: true });
  const demo = (type: string) => page.locator(`.demo-actions [data-do="${type}"]`);
  const heading = async (name: string) => page.getByRole("heading", { name, exact: true }).waitFor();
  const setLanguage = async (lang: string) => {
    await page.locator("select[data-lang]:visible").selectOption(lang);
    await page.locator(`html[lang=${lang}]`).waitFor();
  };
  try {
    await page.goto(origin);
    await snap("home");
    await page.locator("#field").scrollIntoViewIfNeeded();
    await page.locator("#field img").evaluate(async (el) => {
      if (el instanceof HTMLImageElement) await el.decode();
    });
    await page.evaluate(() => window.scrollTo(0, 0));
    await snap("landing", true);
    if (width < 1000) {
      await button("Menu").click();
      await page.keyboard.press("Escape");
      assert.equal(await button("Menu").getAttribute("aria-expanded"), "false");
      await button("Menu").click();
    }
    await page.locator("#menu a[href='#records']").click();
    await page.locator(".record-book summary").nth(1).click();
    assert.equal(await page.locator(".receipt:visible").count(), 8);
    await page.locator(".record-book summary").nth(2).click();
    assert.equal(await page.locator(".receipt:visible").count(), 2);
    await page.locator("#faq summary").first().click();
    await page.locator("#faq details[open] p").waitFor();
    await setLanguage("id");
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.locator("select[data-lang]:visible").blur();
    await snap("beranda");
    await setLanguage("en");
    // "Open app" is the console that reads real keys; the sample says it does not.
    for (const place of [".head-actions", ".print-cta", ".site-foot"]) {
      assert.equal(await page.locator(`${place} a[href="#/enroll"]`).count(), 1);
    }
    await page.locator(".hero .primary").click();
    await heading("Make the first tap.");
    await snap("demo");
    if (size === "desktop") {
      const card = await page.locator(".tap-card").boundingBox();
      const reader = await page.locator(".reader").boundingBox();
      assert(card && reader);
      await page.mouse.move(card.x + card.width / 2, card.y + card.height / 2);
      await page.mouse.down();
      await page.mouse.move(reader.x + reader.width / 2, reader.y + reader.height / 2, { steps: 12 });
      await page.mouse.up();
    } else {
      await page.locator(".tap-card").tap();
    }
    await heading("What did the tap prove?");
    await demo("replay").click();
    await page.getByText(/Duplicate blocked/).waitFor();
    await snap("verified");
    await demo("next").click();
    await heading("The worker gets paid.");
    await snap("payment");
    await demo("next").click();
    await heading("One more tap.");
    await snap("audit");
    await demo("expire").click();
    await heading("The hold goes back.");
    await page.getByText("8.0957563").waitFor();
    await button("Back").click();
    await demo("tap").press("Enter");
    await heading("The full share is paid.");
    await snap("receipt");
    await page.getByRole("link", { name: "Explore the sample app" }).click();
    await heading("New visit");
    await page.getByRole("link", { name: "Use a real USB key or card" }).waitFor();
    await snap("visit");
    const find = page.getByRole("searchbox");
    await find.fill("missing");
    await page.getByText(/No matching patient/).waitFor();
    assert(await button("Simulate card tap").isDisabled());
    await find.fill("");
    await nav("Enroll").click();
    await heading("Enroll a card");
    await snap("enroll");
    await button("Enroll a new card").click();
    await page.getByText("Enrolled as Patient 007").waitFor();
    await button("Enroll with a caregiver's card").click();
    await page.getByText("Enrolled as Patient 008").waitFor();
    await page.getByRole("link", { name: "Start a visit" }).click();
    await page.locator(".choice:has(:checked) .via").waitFor();
    await button("Simulate card tap").click();
    await heading("Paid 1.9042437 TUSD");
    await snap("paid");
    await button("Replay this signature").click();
    await page.getByText(/Rejected: NonceUsed/).waitFor();
    await page.getByRole("link", { name: "Payouts and audits" }).click();
    const rows = page.locator(".payout");
    await rows.first().waitFor();
    await page.locator(".grant-address").first().waitFor();
    assert.equal(await rows.first().locator(".choice-label").textContent(), "Patient 008");
    await snap("payouts");
    if (size === "desktop") await snap("grants", true);
    await rows.first().getByRole("button", { name: "Simulate audit tap" }).click();
    await rows
      .first()
      .getByText(/Audit passed/)
      .waitFor();
    await button("Fail audit").first().click();
    await page.keyboard.press("Escape");
    await button("Fail audit").first().click();
    await button("Confirm failure").click();
    await page.getByText(/Audit failed/).waitFor();
    await button("Settle").first().click();
    await page.getByText(/Released .* to the kader/).waitFor();
    const filter = page.getByLabel("Filter by status");
    await filter.selectOption("Released");
    assert.equal(await page.locator(".payout:visible").count(), 4);
    await filter.selectOption("Failed");
    assert.equal(await page.locator(".payout:visible").count(), 2);
    await nav("Outcomes").click();
    await heading("Treatment outcomes");
    assert.equal(await page.locator(".payout:visible").count(), 8);
    await snap("outcomes");
    await button("Cured").first().click();
    await page.getByRole("dialog").waitFor();
    await snap("attestation");
    await button("Confirm outcome").click();
    await page.getByText("Bonus paid: 5.4406964 TUSD").waitFor();
    await button("Treatment completed").first().click();
    await button("Confirm outcome").click();
    await page.locator(".success").nth(1).waitFor();
    await nav("Visit").click();
    await page.getByRole("radio", { name: /^Patient 008/ }).check();
    await button("Simulate card tap").click();
    await page.getByText(/Already paid today/).waitFor();
    await snap("daily-limit");
    await page.getByRole("radio", { name: /^Patient 007/ }).check();
    await button("Simulate card tap").click();
    await page.locator("[data-audit=not-drawn]").waitFor();
    await page.getByRole("link", { name: "Payouts and audits" }).click();
    await rows.first().getByRole("button", { name: "Settle" }).waitFor();
    assert(await rows.first().getByRole("button", { name: "Settle" }).isDisabled());
    await page.clock.setFixedTime(new Date(start.getTime() + 131_000));
    await rows.first().getByRole("button", { name: "Settle" }).click();
    await rows
      .first()
      .getByText(/Released .* to the kader/)
      .waitFor();
    await nav("Program").click();
    await heading("Program details");
    await snap("program");
    await button("Reset sample data").click();
    await button("Reset").click();
    await heading("New visit");
    await setLanguage("id");
    await heading("Kunjungan baru");
    await page.locator("select[data-lang]:visible").blur();
    await snap("kunjungan");
    await page.context().setOffline(true);
    await page.getByText(/Luring/).waitFor();
    await button("Simulasikan tap").click();
    await heading("Dibayar 1.9042437 TUSD");
    await page.context().setOffline(false);
    await setLanguage("en");
    // Test the disconnected and empty states without a real console.
    await page.route("**/api/**", (route) => route.abort());
    await page.goto(origin + "/#/visit");
    await heading("Records unavailable");
    await snap("unavailable");
    const { config } = JSON.parse(readFileSync(new URL("../src/console/snapshot.json", import.meta.url), "utf8"));
    await page.route("**/api/config", (route) => route.fulfill({ json: config }));
    await page.route("**/api/patients", (route) => route.fulfill({ json: [] }));
    await button("Try again").click();
    await page.getByText(/No cards enrolled yet/).waitFor();
    await snap("empty");
    // A payment that ends after its page was left still reaches the visitor.
    const patient = { handle: "ab".repeat(32), label: "Patient 001", credentialId: "AAAA", enrollTx: "", caregiver: false };
    const paid = {
      ...{ nonce: "cd".repeat(16), txHash: "", explorerUrl: "", kader: config.kader, patientLabel: patient.label },
      ...{ totalDisplay: "2.7 TUSD", upfrontDisplay: "1.9 TUSD", heldDisplay: "0.8 TUSD", tariffDisplay: "Rp 50.000" },
      ...{ audit: false, due: 1, kaderBalanceBeforeDisplay: "0 TUSD", kaderBalanceAfterDisplay: "1.9 TUSD" },
    };
    const challenge = { ...patient, nonce: paid.nonce, challenge: "AAAA", rpId: config.rpId, kader: config.kader, service: 1 };
    let answer = () => {};
    let refuse = false;
    await page.route("**/api/patients", (route) => route.fulfill({ json: [patient] }));
    await page.route("**/api/payouts", (route) => route.fulfill({ json: { now: 1, payouts: [] } }));
    await page.route("**/api/grants", (route) => route.fulfill({ json: { grants: [] } }));
    await page.route("**/api/visit/challenge", (route) => route.fulfill({ json: challenge }));
    await page.route("**/api/visit/submit", async (route) => {
      await new Promise<void>((resolve) => (answer = resolve));
      if (refuse) return route.fulfill({ status: 422, json: { error: { name: "DailyLimit", code: 13, message: "" } } });
      return route.fulfill({ json: paid });
    });
    await page.evaluate(() => {
      const bytes = new ArrayBuffer(1);
      const response = { authenticatorData: bytes, clientDataJSON: bytes, signature: bytes };
      navigator.credentials.get = () => Promise.resolve({ response } as unknown as Credential);
    });
    const payThenLeave = async (leave: () => Promise<void>) => {
      const sent = page.waitForRequest("**/api/visit/submit");
      await button("Tap patient card").click();
      await sent;
      await leave();
      answer();
    };
    await nav("Payouts").click();
    await nav("Visit").click();
    await payThenLeave(() => nav("Payouts").click());
    await page.getByText("Paid 1.9 TUSD · Patient 001").waitFor();
    await snap("paid-elsewhere");
    await page.getByRole("link", { name: "View receipt" }).click();
    await heading("Paid 1.9 TUSD");
    refuse = true;
    await nav("Visit").click();
    assert.equal(await page.getByRole("link", { name: "View receipt" }).count(), 0);
    await payThenLeave(() => nav("Outcomes").click());
    await page.getByText(/Already paid today/).waitFor();
    console.log(`Passed ${size} (${width} × ${height})`);
  } catch (err) {
    console.error("Stopped at", page.url(), await page.title());
    throw err;
  } finally {
    await page.close();
  }
}

const server = await preview({ preview: { host: "127.0.0.1", port: 0, proxy: {} } });
const address = server.httpServer.address();
assert(address && typeof address === "object");
try {
  const browser = await chromium.launch();
  try {
    for (const [name, width, height] of [
      ["desktop", 1440, 960],
      ["tablet", 820, 1080],
      ["mobile", 390, 844],
    ] as const) {
      await test(browser, `http://127.0.0.1:${address.port}`, name, width, height);
    }
    if (axe) console.log(`Scanned ${scans} screens with axe-core`);
    assert(!errors.length, errors.join("\n"));
  } finally {
    await browser.close();
  }
} finally {
  await server.close();
}
