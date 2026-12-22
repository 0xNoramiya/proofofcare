// Runs the built site against a fake console server (fake-server.ts). No request leaves this process.
import { strict as assert } from "node:assert";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { preview } from "vite";
import { fakeServer } from "./fake-server.ts";

const shots = process.env.SHOTS;
const axe = process.env.AXE_SOURCE;
const errors: string[] = [];
let scans = 0;

async function check(page: Page, name: string, fullPage = false) {
  await page.evaluate(async () => {
    await document.fonts.ready;
  });
  await page.mouse.move(1, 1);
  await page.evaluate(async () => {
    const running = document.getAnimations().filter((a) => a.effect?.getComputedTiming().endTime !== Infinity);
    await Promise.allSettled(running.map((a) => a.finished));
  });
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
  let time = start.getTime();
  const wait = async (seconds: number) => {
    time += seconds * 1000;
    await page.clock.setFixedTime(new Date(time));
  };
  await wait(0);
  page.setDefaultTimeout(6_000);
  if (axe) await page.addInitScript({ path: axe });
  page.on("pageerror", (err) => errors.push(String(err)));
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin === origin && !url.pathname.startsWith("/api/")) return route.continue();
    errors.push("Unexpected request " + url.pathname);
    return route.abort();
  });
  const stopServer = await fakeServer(page, () => time);
  // A real card or key signs through the browser: here it only answers.
  await page.addInitScript({
    content: `{
      const bytes = new ArrayBuffer(1);
      const signed = { authenticatorData: bytes, clientDataJSON: bytes, signature: bytes };
      const made = { getPublicKeyAlgorithm: () => -7, getPublicKey: () => bytes };
      navigator.credentials.get = async () => ({ response: signed });
      navigator.credentials.create = async () => ({ rawId: new ArrayBuffer(32), response: made });
    }`,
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
    assert.equal(await page.locator(".stub a.external").count(), 2);
    await demo("replay").click();
    await page.getByText(/Duplicate blocked \(NonceUsed\)/).waitFor();
    await snap("verified");
    await demo("next").click();
    await heading("The worker gets paid.");
    await page.getByText("This one was drawn.").waitFor();
    await snap("payment");
    await demo("next").click();
    await heading("One more tap.");
    await page.getByText("The window closes in 120 s").waitFor();
    await snap("audit");
    // A payment under way survives a change of language.
    await setLanguage("id");
    await heading("Tempelkan lagi.");
    await setLanguage("en");
    await demo("tap").press("Enter");
    await heading("The full share is paid.");
    await snap("receipt");
    // The second visit is not drawn: the rest is released after the window.
    await button("New visit").click();
    await demo("tap").click();
    await heading("What did the tap prove?");
    await demo("next").click();
    await page.getByText("This one was not drawn.").waitFor();
    await demo("next").click();
    await heading("No second tap needed.");
    assert(await demo("settle").isDisabled());
    await snap("not-drawn");
    await wait(131);
    await demo("settle").click();
    await heading("The full share is paid.");
    // The third is drawn, and nobody taps in time.
    await button("New visit").click();
    await demo("tap").click();
    await demo("next").click();
    await demo("next").click();
    await heading("One more tap.");
    await wait(121);
    await heading("The window closed.");
    assert(await demo("settle").isDisabled());
    await wait(10);
    await demo("settle").click();
    await heading("The hold goes back.");
    await snap("returned");
    await page.getByRole("link", { name: "See it in the app" }).click();
    await heading("Payouts and audits");
    await nav("Visit").click();
    await heading("New visit");
    // This browser's own test cards come first; they were all used today.
    assert.match((await page.locator(".choice:has(:checked)").textContent())!, /Patient I.*Your test card/);
    await snap("visit");
    await button("Tap test card").click();
    await page.getByText(/Already paid today/).waitFor();
    await snap("daily-limit");
    const find = page.getByRole("searchbox");
    await find.fill("missing");
    await page.getByText(/No matching patient/).waitFor();
    assert(await button("Tap patient card").isDisabled());
    await find.fill("");
    // One button makes a test card and selects it.
    await button("Make another test card").click();
    await page.locator(".choice:has(:checked)", { hasText: "Patient J" }).waitFor();
    await button("Tap test card").click();
    await page.locator("[data-audit=not-drawn]").waitFor();
    await nav("Enroll").click();
    await heading("Enroll a card");
    await snap("enroll", true);
    // The message shows while the card is registered, also where it starts below the screen.
    let register = () => {};
    await page.route("**/api/enroll", async (route) => {
      await new Promise<void>((resolve) => (register = resolve));
      await route.fallback();
    }, { times: 1 });
    await page.evaluate(() => window.scrollTo(0, 0));
    await button("Enroll a new card").click();
    const registering = page.getByText("Registering on testnet…");
    await registering.waitFor();
    const nav0 = (await page.locator(".desk-nav").boundingBox())!;
    const line = (await registering.boundingBox())!;
    const bottom = nav0.y > height / 2 ? nav0.y : height;
    assert(line.y >= 0 && line.y + line.height <= bottom, `${size}: the progress message is off the screen`);
    register();
    await page.getByText("Enrolled as Patient K").waitFor();
    await button("Use a test card as the caregiver’s").click();
    await page.getByText("Enrolled as Patient L").waitFor();
    await page.getByRole("link", { name: "Start a visit" }).click();
    await page.locator(".selection", { hasText: "Caregiver’s card" }).waitFor();
    await button("Tap test card").click();
    await heading("Paid 1.9042437 TUSD");
    await snap("paid");
    await button("Replay this signature").click();
    await page.getByText(/Rejected: NonceUsed/).waitFor();
    await page.getByRole("link", { name: "Payouts and audits" }).click();
    const rows = page.locator(".payout");
    await rows.first().waitFor();
    await page.locator(".grant-address").first().waitFor();
    assert.equal(await rows.first().locator(".choice-label").textContent(), "Patient L");
    await snap("payouts");
    if (size === "desktop") await snap("grants", true);
    await rows.first().getByRole("button", { name: "Patient taps for the auditor" }).click();
    await rows
      .first()
      .getByText(/Audit passed/)
      .waitFor();
    // A card or key that is not a test card signs through the browser.
    await nav("Visit").click();
    await page.getByRole("radio", { name: /^Patient K/ }).check();
    await button("Tap patient card").click();
    await page.locator("[data-audit=not-drawn]").waitFor();
    await nav("Visit").click();
    await page.getByRole("radio", { name: /^Patient F/ }).check();
    await button("Tap patient card").click();
    await page.locator("[data-audit=drawn]").waitFor();
    await page.getByRole("link", { name: "Payouts and audits" }).click();
    await button("Fail audit").first().click();
    await page.keyboard.press("Escape");
    await button("Fail audit").first().click();
    await button("Confirm failure").click();
    await page.getByText(/Audit failed/).waitFor();
    const patientK = page.locator(".payout", { hasText: "Patient K" });
    assert(await patientK.getByRole("button", { name: "Settle" }).isDisabled());
    await wait(131);
    await patientK.getByRole("button", { name: "Settle" }).click();
    await patientK.getByText(/Released .* to the kader/).waitFor();
    const filter = page.getByLabel("Filter by status");
    await filter.selectOption("Failed");
    assert.equal(await page.locator(".payout:visible").count(), 3);
    await nav("Outcomes").click();
    await heading("Treatment outcomes");
    assert.equal(await page.locator(".payout:visible").count(), 12);
    await snap("outcomes");
    await button("Cured").first().click();
    await page.getByRole("dialog").waitFor();
    await snap("attestation");
    await button("Confirm outcome").click();
    await page.getByText("Bonus paid: 5.4406964 TUSD").waitFor();
    await button("Treatment completed").first().click();
    await button("Confirm outcome").click();
    await page.locator(".success").nth(1).waitFor();
    await nav("Program").click();
    await heading("Program details");
    await snap("program");
    await nav("Visit").click();
    await heading("New visit");
    await setLanguage("id");
    await heading("Kunjungan baru");
    await page.locator("select[data-lang]:visible").blur();
    await snap("kunjungan");
    await page.context().setOffline(true);
    await page.getByText(/Luring/).waitFor();
    await button("Tempelkan kartu uji").click();
    await page.getByText(/Periksa koneksi/).waitFor();
    await page.context().setOffline(false);
    await setLanguage("en");
    await heading("New visit");
    await stopServer();
    // Test the disconnected and empty states without a real console.
    await page.route("**/api/**", (route) => route.abort());
    await page.reload();
    await heading("Records unavailable");
    await snap("unavailable");
    const { config } = JSON.parse(readFileSync(new URL("snapshot.json", import.meta.url), "utf8"));
    await page.route("**/api/config", (route) => route.fulfill({ json: config }));
    await page.route("**/api/patients", (route) => route.fulfill({ json: [] }));
    await button("Try again").click();
    await page.getByText(/No cards enrolled yet/).waitFor();
    await snap("empty");
    // A payment that ends after its page was left still reaches the visitor.
    const patient = { handle: "ab".repeat(32), label: "Patient 001", credentialId: "AAAA", enrollTx: "", caregiver: false, testCard: false };
    const paid = {
      ...{ nonce: "cd".repeat(16), txHash: "", explorerUrl: "", kader: config.kader, patientLabel: patient.label },
      ...{ totalDisplay: "2.7 TUSD", upfrontDisplay: "1.9 TUSD", heldDisplay: "0.8 TUSD", tariffDisplay: "Rp 50.000" },
      ...{ audit: false, due: 1, now: 1, kaderBalanceBeforeDisplay: "0 TUSD", kaderBalanceAfterDisplay: "1.9 TUSD" },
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
    const alerts = await page.locator("[role=alert]").allTextContents();
    console.error("Stopped at", size, page.url(), await page.title(), ...alerts);
    throw err;
  } finally {
    await page.close();
  }
}

/** A tab opened before a deploy: the files it asks for next are gone. */
async function testDeploy(browser: Browser, origin: string) {
  const page = await browser.newPage();
  page.setDefaultTimeout(6_000);
  let loads = 0;
  let deployed = false;
  let gone = true;
  page.on("load", () => loads++);
  await page.route("**/api/**", (route) => route.abort());
  await page.route("**/assets/demo-*.js", (route) => (gone ? route.fulfill({ status: 404, body: "" }) : route.continue()));
  await page.route(origin + "/", async (route) => {
    // The new version is served to the check, then to the reload.
    if (!deployed) return route.continue();
    if (route.request().isNavigationRequest()) gone = false;
    else return route.fulfill({ contentType: "text/html", body: '<script type="module" src="/assets/index-new.js"></script>' });
    return route.continue();
  });
  const open = (hash: string) => page.evaluate((to) => void (location.hash = to), hash);
  await page.goto(origin);
  // A missing file without a new version is an error, not a reason to reload.
  await open("#/demo");
  await page.getByText("Couldn’t load the app").waitFor();
  assert.equal(loads, 1);
  await open("#top");
  await page.locator("html:not(.in-app)").waitFor();
  deployed = true;
  await open("#/demo");
  await page.getByRole("heading", { name: "Make the first tap." }).waitFor();
  assert.equal(loads, 2);
  assert.equal(new URL(page.url()).hash, "#/demo");
  await page.close();
  console.log("Passed a deploy while a tab was open");
}

const server = await preview({ preview: { host: "127.0.0.1", port: 0, proxy: {} } });
const address = server.httpServer.address();
assert(address && typeof address === "object");
try {
  const browser = await chromium.launch();
  try {
    const origin = `http://127.0.0.1:${address.port}`;
    await Promise.all([
      test(browser, origin, "desktop", 1440, 960),
      test(browser, origin, "tablet", 820, 1080),
      test(browser, origin, "mobile", 390, 844),
      testDeploy(browser, origin),
    ]);
    if (axe) console.log(`Scanned ${scans} screens with axe-core`);
    assert(!errors.length, errors.join("\n"));
  } finally {
    await browser.close();
  }
} finally {
  await server.close();
}
