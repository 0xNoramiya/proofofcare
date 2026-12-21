import "./style.css";
import { ApiError, api, type AppConfig, type PaidVisit, type Patient } from "./api.ts";
import { createCardCredential, signWithCard, webauthnAvailable } from "./card.ts";

// ------------------------------------------------------------------ helpers

type Child = Node | string | null | undefined | false;
type Attrs = Record<string, string | boolean | ((event: Event) => void)>;

function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Attrs = {}, ...children: Child[]) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (typeof value === "function") el.addEventListener(key.replace(/^on/, ""), value);
    else if (value === true) el.setAttribute(key, "");
    else if (value !== false) el.setAttribute(key, value);
  }
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    el.append(child);
  }
  return el;
}

function id(lang: string): HTMLSpanElement {
  return h("span", { lang: "id", class: "id" }, lang);
}

function short(value: string, head = 6, tail = 4): string {
  return value.length <= head + tail + 1 ? value : `${value.slice(0, head)}…${value.slice(-tail)}`;
}

function txLink(url: string, hash: string): HTMLAnchorElement {
  return h("a", { href: url, target: "_blank", rel: "noopener", class: "mono" }, short(hash, 10, 8));
}

function describeError(err: unknown): { title: string; detail: string } {
  if (err instanceof ApiError) {
    const code = err.code === undefined ? "" : ` (#${err.code})`;
    return { title: `${err.errorName}${code}`, detail: err.message };
  }
  if (err instanceof DOMException && err.name === "NotAllowedError") {
    return { title: "Card prompt closed", detail: "The tap or touch was cancelled or timed out. Try again." };
  }
  if (err instanceof DOMException && err.name === "InvalidStateError") {
    return { title: "Card already registered", detail: "This card already holds a credential for this site." };
  }
  if (err instanceof DOMException && err.name === "SecurityError") {
    return { title: "Wrong origin", detail: "WebAuthn refused this origin. Check RP_ID and ORIGIN." };
  }
  return { title: "Something went wrong", detail: err instanceof Error ? err.message : String(err) };
}

function errorBox(err: unknown): HTMLElement {
  const { title, detail } = describeError(err);
  return h("div", { class: "alert", role: "alert" }, h("strong", {}, title), h("p", {}, detail));
}

// -------------------------------------------------------------------- state

const app = document.getElementById("app")!;
let config: AppConfig | undefined;
let lastPaid: PaidVisit | undefined;

function setTab(tab: string): void {
  for (const link of document.querySelectorAll<HTMLAnchorElement>(".tabs a")) {
    if (link.dataset.tab === tab) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }
}

function show(...nodes: Node[]): void {
  app.replaceChildren(...nodes);
}

// -------------------------------------------------------------------- visit

const SERVICES: Array<[number, string]> = [[1, "TB treatment-support visit"]];

type StepState = "idle" | "active" | "done" | "failed";

function stepList(labels: Array<[string, string]>) {
  const items = labels.map(([en, idText]) =>
    h("li", { "data-state": "idle" }, h("span", { class: "dot", "aria-hidden": "true" }), h("span", {}, en, " ", id(idText))),
  );
  const set = (index: number, state: StepState) => items[index]?.setAttribute("data-state", state);
  return { list: h("ol", { class: "steps", "aria-live": "polite" }, ...items), set };
}

function tapIllustration(): SVGSVGElement {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 120 64");
  svg.setAttribute("class", "tap-art");
  svg.setAttribute("aria-hidden", "true");
  svg.innerHTML =
    '<rect x="10" y="18" width="52" height="34" rx="5" class="card"/>' +
    '<rect x="17" y="26" width="10" height="8" rx="1.5" class="chip"/>' +
    '<path d="M72 26a14 14 0 0 1 0 12M79 21a22 22 0 0 1 0 22M86 16a30 30 0 0 1 0 32" class="waves"/>' +
    '<rect x="96" y="8" width="18" height="48" rx="4" class="phone"/>';
  return svg;
}

async function renderVisit(): Promise<void> {
  setTab("visit");
  const status = h("div", { class: "status" });
  const patientsBox = h("fieldset", { class: "patients" }, h("legend", {}, "Patient ", id("Pasien")));
  const service = h(
    "select",
    { id: "service", name: "service" },
    ...SERVICES.map(([code, label]) => h("option", { value: String(code) }, label)),
  );
  const tap = h("button", { class: "primary", type: "button", disabled: true }, "Tap patient card ", id("Tempelkan kartu"));
  const { list, set } = stepList([
    ["Challenge from the contract", "Tantangan dari kontrak"],
    ["Patient taps the card", "Pasien menempelkan kartu"],
    ["Stellar pays the kader", "Stellar membayar kader"],
  ]);

  show(
    h(
      "section",
      { class: "panel" },
      h("h2", {}, "New visit ", id("Kunjungan baru")),
      h(
        "p",
        { class: "lede" },
        "Pick the patient, then they tap their NFC card on the phone or touch their USB security key. The program pays only if that card or key signs this visit.",
      ),
      patientsBox,
      h("label", { class: "field", for: "service" }, h("span", {}, "Service ", id("Layanan: pendampingan TBC")), service),
      tapIllustration(),
      tap,
      list,
      status,
    ),
  );

  let patients: Patient[];
  try {
    patients = await api.patients();
  } catch (err) {
    status.replaceChildren(errorBox(err));
    return;
  }
  if (patients.length === 0) {
    patientsBox.append(
      h("p", { class: "empty" }, "No cards enrolled yet. ", h("a", { href: "#/enroll" }, "Enroll a card first"), "."),
    );
    return;
  }
  patients.forEach((p, i) => {
    patientsBox.append(
      h(
        "label",
        { class: "choice" },
        h("input", { type: "radio", name: "patient", value: p.handle, checked: i === patients.length - 1 }),
        h("span", { class: "choice-label" }, p.label),
        h("span", { class: "mono muted" }, short(p.handle, 8, 6)),
      ),
    );
  });
  tap.disabled = !webauthnAvailable();

  tap.addEventListener("click", async () => {
    const handle = patientsBox.querySelector<HTMLInputElement>("input:checked")?.value;
    if (!handle || !config) return;
    tap.disabled = true;
    status.replaceChildren();
    let step = 0;
    try {
      set(0, "active");
      const challenge = await api.challenge(handle, Number(service.value));
      set(0, "done");
      step = 1;
      set(1, "active");
      const assertion = await signWithCard({
        rpId: challenge.rpId,
        challenge: challenge.challenge,
        credentialId: challenge.credentialId,
      });
      set(1, "done");
      step = 2;
      set(2, "active");
      lastPaid = await api.submit({ nonce: challenge.nonce, ...assertion });
      set(2, "done");
      location.hash = "#/result";
    } catch (err) {
      set(step, "failed");
      status.replaceChildren(errorBox(err));
      tap.disabled = false;
    }
  });
}

// ------------------------------------------------------------------- result

function renderResult(): void {
  setTab("visit");
  const paid = lastPaid;
  if (!paid || !config) {
    location.hash = "#/visit";
    return;
  }
  const replayOut = h("div", { class: "replay-out", "aria-live": "polite" });
  const replay = h("button", { class: "secondary", type: "button" }, "Replay this signature ", id("Kirim ulang tanda tangan"));
  replay.addEventListener("click", async () => {
    replay.disabled = true;
    replayOut.replaceChildren(h("p", { class: "muted" }, "Sending the same signed payload again…"));
    try {
      const r = await api.replay();
      replay.remove();
      replayOut.replaceChildren(
        h(
          "div",
          { class: "rejected", role: "status" },
          h("strong", {}, `Rejected: ${r.error.name}${r.error.code === undefined ? "" : ` (#${r.error.code})`}`),
          h("p", {}, r.error.message),
          r.onChain
            ? h("p", {}, "Failed transaction on-chain: ", txLink(r.onChain.explorerUrl, r.onChain.txHash))
            : null,
        ),
      );
    } catch (err) {
      replayOut.replaceChildren(errorBox(err));
      replay.disabled = false;
    }
  });

  show(
    h(
      "section",
      { class: "paid" },
      h("p", { class: "paid-kicker" }, "Visit recorded ", id("Kunjungan tercatat")),
      h("h2", { class: "paid-amount" }, `Paid ${paid.amountDisplay}`),
      h(
        "p",
        { class: "paid-to" },
        `to kader `,
        h("span", { class: "mono" }, short(paid.kader)),
        ` for ${paid.patientLabel}`,
      ),
      h(
        "dl",
        { class: "facts" },
        h("dt", {}, "Kader balance ", id("Saldo kader")),
        h("dd", { class: "num" }, `${paid.kaderBalanceBeforeDisplay} → ${paid.kaderBalanceAfterDisplay}`),
        h("dt", {}, "Transaction ", id("Transaksi")),
        h("dd", {}, txLink(paid.explorerUrl, paid.txHash)),
      ),
      replay,
      replayOut,
      h("a", { href: "#/visit", class: "button ghost" }, "New visit ", id("Kunjungan baru")),
    ),
  );
}

// ------------------------------------------------------------------- enroll

async function renderEnroll(): Promise<void> {
  setTab("enroll");
  const status = h("div", { class: "status", "aria-live": "polite" });
  const list = h("ul", { class: "enrolled" });
  const button = h("button", { class: "primary", type: "button", disabled: !webauthnAvailable() }, "Enroll a new card ", id("Daftarkan kartu baru"));

  const refresh = async () => {
    const patients = await api.patients();
    list.replaceChildren(
      ...patients.map((p) =>
        h(
          "li",
          {},
          h("span", { class: "choice-label" }, p.label),
          h("span", { class: "mono muted" }, short(p.handle, 8, 6)),
          config ? txLink(`${config.explorer}/tx/${p.enrollTx}`, p.enrollTx) : null,
        ),
      ),
    );
    if (patients.length === 0) list.append(h("li", { class: "empty" }, "No cards enrolled yet."));
  };

  button.addEventListener("click", async () => {
    if (!config) return;
    button.disabled = true;
    status.replaceChildren(h("p", { class: "muted" }, "Tap the new card on the phone, or touch the USB key…"));
    try {
      const credential = await createCardCredential(config.rpId);
      status.replaceChildren(h("p", { class: "muted" }, "Admin is signing the enrollment on Stellar…"));
      const result = await api.enroll(credential.credentialId, credential.publicKeySpki);
      status.replaceChildren(
        h(
          "div",
          { class: "success", role: "status" },
          h("strong", {}, `Enrolled as ${result.label}`),
          h("p", {}, "Transaction: ", txLink(result.explorerUrl, result.txHash)),
        ),
      );
      await refresh();
    } catch (err) {
      status.replaceChildren(errorBox(err));
    } finally {
      button.disabled = false;
    }
  });

  show(
    h(
      "section",
      { class: "panel" },
      h("h2", {}, "Enroll a card ", id("Daftarkan kartu")),
      h(
        "p",
        { class: "lede" },
        "Puskesmas staff register a FIDO2 NFC card or USB security key. The program admin signs the enrollment on Stellar. The patient gets a random handle and a fictional label, never a name or ID number.",
      ),
      button,
      status,
      h("h3", {}, "Enrolled cards ", id("Kartu terdaftar")),
      list,
    ),
  );
  await refresh().catch((err: unknown) => status.replaceChildren(errorBox(err)));
}

// ------------------------------------------------------------------- router

function renderFooter(cfg: AppConfig): void {
  const footer = document.getElementById("footer")!;
  footer.replaceChildren(
    h(
      "dl",
      {},
      h("dt", {}, "Program contract"),
      h("dd", {}, h("a", { href: `${cfg.explorer}/contract/${cfg.contractId}`, target: "_blank", rel: "noopener", class: "mono" }, short(cfg.contractId, 8, 6))),
      h("dt", {}, "Kader"),
      h("dd", {}, h("a", { href: `${cfg.explorer}/account/${cfg.kader}`, target: "_blank", rel: "noopener", class: "mono" }, short(cfg.kader, 8, 6))),
      h("dt", {}, "Tariff"),
      h("dd", {}, `${cfg.tariffDisplay} per visit`),
      h("dt", {}, "RP ID"),
      h("dd", { class: "mono" }, cfg.rpId),
    ),
  );
}

async function route(): Promise<void> {
  const page = location.hash.replace(/^#\/?/, "") || "visit";
  if (page === "enroll") await renderEnroll();
  else if (page === "result") renderResult();
  else await renderVisit();
  app.focus({ preventScroll: true });
}

async function start(): Promise<void> {
  try {
    config = await api.config();
    renderFooter(config);
  } catch (err) {
    show(errorBox(err));
    return;
  }
  if (!webauthnAvailable()) {
    document.querySelector(".masthead")?.after(
      h(
        "div",
        { class: "alert", role: "alert" },
        h("strong", {}, "WebAuthn unavailable"),
        h("p", {}, "Open this page over https or on localhost in Chrome (use adb reverse on Android)."),
      ),
    );
  }
  window.addEventListener("hashchange", () => void route());
  await route();
}

void start();
