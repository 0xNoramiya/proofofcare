import "./style.css";
import {
  ApiError,
  api,
  type AppConfig,
  type OutcomeRow,
  type PaidVisit,
  type Patient,
  type PayoutRow,
  type PayoutStatus,
  type TxResult,
} from "./api.ts";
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

function clock(unixSeconds: number): string {
  return new Date(unixSeconds * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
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

function successBox(title: string, result: TxResult, extra?: string): HTMLElement {
  return h(
    "div",
    { class: "success", role: "status" },
    h("strong", {}, title),
    extra ? h("p", {}, extra) : null,
    h("p", {}, "Transaction: ", txLink(result.explorerUrl, result.txHash)),
  );
}

// -------------------------------------------------------------------- state

const app = document.getElementById("app")!;
let config: AppConfig | undefined;
let lastPaid: PaidVisit | undefined;
/** Per-page timer (countdowns); cleared on every route change. */
let ticker: number | undefined;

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
        patientLabel(p),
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
      if (challenge.caregiver) {
        status.replaceChildren(h("p", { class: "muted" }, "This patient is enrolled through a caregiver: the caregiver taps their card."));
      }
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

/** A patient's label, marked when their caregiver's card taps for them. */
function patientLabel(p: Patient): HTMLSpanElement {
  return h(
    "span",
    { class: "choice-label" },
    p.label,
    p.caregiver ? h("small", { class: "via" }, "caregiver's card ", id("kartu pendamping")) : null,
  );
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
      h("h2", { class: "paid-amount" }, `Paid ${paid.upfrontDisplay}`),
      h(
        "p",
        { class: "paid-to" },
        `now to kader `,
        h("span", { class: "mono" }, short(paid.kader)),
        ` for ${paid.patientLabel}`,
      ),
      h(
        "dl",
        { class: "facts" },
        h("dt", {}, "Tariff ", id("Tarif")),
        h("dd", {}, `${paid.tariffDisplay} = ${paid.totalDisplay}`),
        h("dt", {}, "Held ", id("Ditahan")),
        h("dd", {}, `${paid.heldDisplay} until ${clock(paid.due)}`),
        h("dt", {}, "Audit ", id("Audit")),
        h(
          "dd",
          { "data-audit": paid.audit ? "drawn" : "not-drawn" },
          paid.audit
            ? "Drawn. An auditor must see this card tapped again before then."
            : "Not drawn. Anyone can release the held share after then.",
        ),
        h("dt", {}, "Kader balance ", id("Saldo kader")),
        h("dd", { class: "num" }, `${paid.kaderBalanceBeforeDisplay} → ${paid.kaderBalanceAfterDisplay}`),
        h("dt", {}, "Transaction ", id("Transaksi")),
        h("dd", {}, txLink(paid.explorerUrl, paid.txHash)),
      ),
      replay,
      replayOut,
      h("a", { href: "#/payouts", class: "button ghost" }, "Payouts and audits ", id("Pembayaran dan audit")),
      h("a", { href: "#/visit", class: "button ghost" }, "New visit ", id("Kunjungan baru")),
    ),
  );
}

// ------------------------------------------------------------------ payouts

const STATUS_TEXT: Record<string, [string, string]> = {
  audit: ["Audit pending", "Menunggu audit"],
  held: ["Held", "Ditahan"],
  Released: ["Released", "Dicairkan"],
  Failed: ["Returned to program", "Kembali ke program"],
  Unknown: ["Unknown", "Tidak diketahui"],
};

/**
 * Settlement needs the ledger's time to pass `due`, and ledger time trails the
 * wall clock by up to one ledger, so the console waits this much longer.
 */
const LEDGER_LAG_S = 10;

function payoutKey(p: PayoutRow): string {
  if (p.status === "Open") return p.audit ? "audit" : "held";
  return p.status;
}

async function renderPayouts(): Promise<void> {
  setTab("payouts");
  const status = h("div", { class: "status", "aria-live": "polite" });
  const list = h("ul", { class: "payouts" });
  const grantList = h("ul", { class: "enrolled grants" }, h("li", { class: "empty" }, "Reading deposits…"));
  const lede = config
    ? `Each visit pays ${config.upfrontPercent}% at once and holds the rest for ${config.auditWindow} s. ` +
      `${config.auditPercent}% of visits are drawn for audit: their held share is released only after an ` +
      `auditor sees the patient tap the same card again. Anyone can settle a payout once its window ends.`
    : "";
  show(
    h(
      "section",
      { class: "panel" },
      h("h2", {}, "Payouts and audits ", id("Pembayaran dan audit")),
      h("p", { class: "lede" }, lede),
      status,
      list,
    ),
    h(
      "section",
      { class: "panel" },
      h("h2", {}, "Funding by grant ", id("Dana per hibah")),
      h(
        "p",
        { class: "lede" },
        "Each grant has its own deposit address: the program's address with the grant ID attached (a muxed contract address, Protocol 30). A donor sends TUSD to it from any Stellar wallet. The program receives the funds, and the token's transfer event records which grant they came for.",
      ),
      grantList,
    ),
  );
  void api
    .grants()
    .then(({ grants }) =>
      grantList.replaceChildren(
        ...grants.map((g) =>
          h(
            "li",
            { class: "grant" },
            h("span", { class: "choice-label" }, `Grant ${g.id}`, h("small", { class: "via" }, `${g.deposits.length} deposit(s)`)),
            h("span", { class: "num" }, g.totalDisplay),
            h("code", { class: "mono grant-address" }, g.address),
          ),
        ),
      ),
    )
    .catch((err: unknown) => grantList.replaceChildren(errorBox(err)));

  let rows: PayoutRow[] = [];
  let skew = 0;
  const updaters: Array<() => void> = [];

  /** Runs one payout action; on success the row shows its new status and the result stays visible. */
  const act = async (
    button: HTMLButtonElement,
    li: HTMLElement,
    out: HTMLElement,
    run: () => Promise<{ box: HTMLElement; status: PayoutStatus }>,
  ) => {
    button.disabled = true;
    button.dataset.busy = "1";
    out.replaceChildren(h("p", { class: "muted" }, "Working…"));
    try {
      const { box, status } = await run();
      const [en, idText] = STATUS_TEXT[status] ?? STATUS_TEXT.Unknown!;
      li.dataset.status = status;
      li.querySelector(".chip")?.replaceChildren(en, " ", id(idText));
      li.querySelector(".payout-actions")?.remove();
      li.querySelector(".payout-when")?.remove();
      out.replaceChildren(box);
    } catch (err) {
      out.replaceChildren(errorBox(err));
      button.disabled = false;
      delete button.dataset.busy;
    }
  };

  const item = (p: PayoutRow): HTMLElement => {
    const [en, idText] = STATUS_TEXT[payoutKey(p)] ?? STATUS_TEXT.Unknown!;
    const when = h("p", { class: "payout-when muted" });
    const out = h("div", { class: "payout-out", "aria-live": "polite" });
    const actions = h("div", { class: "payout-actions" });
    const li = h(
      "li",
      { class: "payout", "data-status": payoutKey(p), "data-nonce": p.nonce },
      h(
        "div",
        { class: "payout-head" },
        h("span", { class: "choice-label" }, p.label),
        h("span", { class: "chip" }, en, " ", id(idText)),
      ),
      h("p", { class: "num payout-amounts" }, `${p.upfrontDisplay} paid, ${p.heldDisplay} held`),
      when,
      actions,
      out,
    );
    if (p.status !== "Open") {
      when.replaceChildren("Visit ", txLink(`${config?.explorer}/tx/${p.txHash}`, p.txHash));
      return li;
    }

    const settle = h("button", { class: "ghost compact", type: "button" }, "Settle ", id("Selesaikan"));
    settle.addEventListener("click", () =>
      act(settle, li, out, async () => {
        const r = await api.settle(p.nonce);
        const released = r.status === "Released";
        return {
          status: released ? "Released" : "Failed",
          box: successBox(
            released ? `Released ${p.heldDisplay} to the kader` : `Audit expired: ${p.heldDisplay} returned to the program`,
            r,
          ),
        };
      }),
    );
    if (p.audit) {
      const tap = h(
        "button",
        { class: "primary compact", type: "button" },
        "Patient taps for the auditor ",
        id("Pasien menempelkan kartu untuk auditor"),
      );
      const fail = h("button", { class: "secondary compact", type: "button" }, "Fail audit ", id("Audit gagal"));
      tap.addEventListener("click", () =>
        act(tap, li, out, async () => {
          const challenge = await api.auditChallenge(p.nonce);
          const assertion = await signWithCard({
            rpId: challenge.rpId,
            challenge: challenge.challenge,
            credentialId: challenge.credentialId,
          });
          const r = await api.passAudit({ nonce: p.nonce, ...assertion });
          return {
            status: "Released",
            box: successBox(
              `Audit passed: released ${r.amountDisplay}`,
              r,
              `Kader balance ${r.kaderBalanceBeforeDisplay} → ${r.kaderBalanceAfterDisplay}`,
            ),
          };
        }),
      );
      fail.addEventListener("click", () =>
        act(fail, li, out, async () => ({
          status: "Failed",
          box: successBox(`Audit failed: ${p.heldDisplay} returned to the program`, await api.failAudit(p.nonce)),
        })),
      );
      actions.append(tap, fail, settle);
      updaters.push(() => {
        const now = Date.now() / 1000 + skew;
        const open = now <= p.due;
        tap.hidden = fail.hidden = !open;
        settle.hidden = now <= p.due + LEDGER_LAG_S;
        when.textContent = open
          ? `Audit window closes at ${clock(p.due)}`
          : "Audit window closed. Settling returns the held share to the program.";
      });
    } else {
      actions.append(settle);
      updaters.push(() => {
        const left = Math.ceil(p.due + LEDGER_LAG_S - (Date.now() / 1000 + skew));
        settle.disabled = left > 0 || settle.dataset.busy === "1";
        when.textContent =
          left > 0 ? `Releasable at ${clock(p.due + LEDGER_LAG_S)} (in ${left} s)` : "Window ended. Anyone can settle.";
      });
    }
    return li;
  };

  async function refresh(): Promise<void> {
    const res = await api.payouts();
    skew = res.now - Date.now() / 1000;
    rows = res.payouts;
    updaters.length = 0;
    list.replaceChildren(...rows.map(item));
    if (rows.length === 0) list.append(h("li", { class: "empty" }, "No paid visits yet."));
    for (const update of updaters) update();
  }

  try {
    await refresh();
  } catch (err) {
    status.replaceChildren(errorBox(err));
  }
  ticker = window.setInterval(() => {
    for (const update of updaters) update();
  }, 1000);
}

// ----------------------------------------------------------------- outcomes

const OUTCOMES: Array<[number, string, string]> = [
  [1, "Cured", "Sembuh"],
  [2, "Treatment completed", "Pengobatan lengkap"],
];

async function renderOutcomes(): Promise<void> {
  setTab("outcomes");
  const status = h("div", { class: "status", "aria-live": "polite" });
  const list = h("ul", { class: "payouts" });
  show(
    h(
      "section",
      { class: "panel" },
      h("h2", {}, "Treatment outcomes ", id("Hasil pengobatan")),
      h(
        "p",
        { class: "lede" },
        `A clinician attests that a patient was cured or completed treatment. The kader who made paid visits ` +
          `gets a one-time bonus of ${config?.bonusDisplay ?? "the program's bonus"}, converted at today's rate.`,
      ),
      status,
      list,
    ),
  );

  const item = (row: OutcomeRow): HTMLElement => {
    const out = h("div", { class: "payout-out", "aria-live": "polite" });
    const attested = OUTCOMES.find(([code]) => code === row.outcome);
    const li = h(
      "li",
      { class: "payout", "data-handle": row.handle },
      h(
        "div",
        { class: "payout-head" },
        h("span", { class: "choice-label" }, row.label),
        attested ? h("span", { class: "chip" }, attested[1], " ", id(attested[2])) : null,
      ),
      h("p", { class: "muted" }, `${row.visits} paid visit${row.visits === 1 ? "" : "s"} by this kader`),
      out,
    );
    if (attested) return li;
    const actions = h("div", { class: "payout-actions" });
    for (const [code, en, idText] of OUTCOMES) {
      const button = h("button", { class: "ghost compact", type: "button", disabled: row.visits === 0 }, en, " ", id(idText));
      button.addEventListener("click", async () => {
        for (const b of actions.querySelectorAll("button")) b.disabled = true;
        out.replaceChildren(h("p", { class: "muted" }, "Clinician is signing the attestation on Stellar…"));
        try {
          const r = await api.attest(row.handle, code);
          actions.remove();
          li.querySelector(".payout-head")?.append(h("span", { class: "chip" }, en, " ", id(idText)));
          out.replaceChildren(
            successBox(`Bonus paid: ${r.amountDisplay}`, r, `Kader balance ${r.kaderBalanceBeforeDisplay} → ${r.kaderBalanceAfterDisplay}`),
          );
        } catch (err) {
          out.replaceChildren(errorBox(err));
          for (const b of actions.querySelectorAll("button")) b.disabled = row.visits === 0;
        }
      });
      actions.append(button);
    }
    li.insertBefore(actions, out);
    return li;
  };

  try {
    const rows = await api.outcomes();
    list.replaceChildren(...rows.map(item));
    if (rows.length === 0) list.append(h("li", { class: "empty" }, "No cards enrolled yet."));
  } catch (err) {
    status.replaceChildren(errorBox(err));
  }
}

// ------------------------------------------------------------------- enroll

async function renderEnroll(): Promise<void> {
  setTab("enroll");
  const status = h("div", { class: "status", "aria-live": "polite" });
  const list = h("ul", { class: "enrolled" });
  const button = h("button", { class: "primary", type: "button", disabled: !webauthnAvailable() }, "Enroll a new card ", id("Daftarkan kartu baru"));
  const caregiverButton = h(
    "button",
    { class: "secondary", type: "button", disabled: !webauthnAvailable() },
    "Enroll with a caregiver's card ",
    id("Daftarkan dengan kartu pendamping"),
  );

  const refresh = async () => {
    const patients = await api.patients();
    list.replaceChildren(
      ...patients.map((p) =>
        h(
          "li",
          {},
          patientLabel(p),
          h("span", { class: "mono muted" }, short(p.handle, 8, 6)),
          config ? txLink(`${config.explorer}/tx/${p.enrollTx}`, p.enrollTx) : null,
        ),
      ),
    );
    if (patients.length === 0) list.append(h("li", { class: "empty" }, "No cards enrolled yet."));
  };

  const enroll = async (caregiver: boolean) => {
    if (!config) return;
    button.disabled = true;
    caregiverButton.disabled = true;
    status.replaceChildren(
      h(
        "p",
        { class: "muted" },
        caregiver ? "Caregiver: tap your card on the phone, or touch the USB key…" : "Tap the new card on the phone, or touch the USB key…",
      ),
    );
    try {
      const credential = await createCardCredential(config.rpId);
      status.replaceChildren(
        h(
          "p",
          { class: "muted" },
          caregiver
            ? "Admin is deploying the caregiver's card account and the patient's account on Stellar…"
            : "Admin is signing the enrollment on Stellar…",
        ),
      );
      const result = await api.enroll(credential.credentialId, credential.publicKeySpki, caregiver);
      const explorer = config.explorer;
      status.replaceChildren(
        h(
          "div",
          { class: "success", role: "status" },
          h("strong", {}, `Enrolled as ${result.label}`),
          h("p", {}, "Transaction: ", txLink(result.explorerUrl, result.txHash)),
          result.caregiver
            ? h(
                "p",
                {},
                "Patient account ",
                h("a", { href: `${explorer}/contract/${result.caregiver.account}`, target: "_blank", rel: "noopener" }, short(result.caregiver.account)),
                ", caregiver's card account ",
                h(
                  "a",
                  { href: `${explorer}/contract/${result.caregiver.cardAccount}`, target: "_blank", rel: "noopener" },
                  short(result.caregiver.cardAccount),
                ),
              )
            : null,
        ),
      );
      await refresh();
    } catch (err) {
      status.replaceChildren(errorBox(err));
    } finally {
      button.disabled = false;
      caregiverButton.disabled = false;
    }
  };
  button.addEventListener("click", () => void enroll(false));
  caregiverButton.addEventListener("click", () => void enroll(true));

  show(
    h(
      "section",
      { class: "panel" },
      h("h2", {}, "Enroll a card ", id("Daftarkan kartu")),
      h(
        "p",
        { class: "lede" },
        "Puskesmas staff register a FIDO2 NFC card or USB security key. The enrollment desk key signs the enrollment on Stellar, through the program's admin account, which lets it do nothing else. The patient gets a random handle and a fictional label, never a name or ID number.",
      ),
      h(
        "p",
        { class: "muted" },
        "A patient who cannot tap (a child, or someone too ill) can be enrolled with a caregiver's card instead. The patient gets a Stellar account that accepts only that caregiver's card, and only for visits and audits in this program.",
      ),
      button,
      caregiverButton,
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
  const link = (path: string, value: string) =>
    h("a", { href: `${cfg.explorer}/${path}/${value}`, target: "_blank", rel: "noopener", class: "mono" }, short(value, 8, 6));
  footer.replaceChildren(
    h(
      "dl",
      {},
      h("dt", {}, "Program contract"),
      h("dd", {}, link("contract", cfg.contractId)),
      h("dt", {}, "Program admin"),
      h(
        "dd",
        {},
        link("contract", cfg.adminAccount.contractId),
        ` smart account. This console signs only under rule ${cfg.adminAccount.deskRule}: ` +
          `${cfg.adminAccount.deskFunctions.join(", ")}, until ledger ${cfg.adminAccount.deskValidUntilLedger}`,
      ),
      h("dt", {}, "Rupiah oracle"),
      h("dd", {}, link("contract", cfg.oracleId)),
      h("dt", {}, "Kader"),
      h("dd", {}, link("account", cfg.kader)),
      h("dt", {}, "Tariff"),
      h("dd", {}, `${cfg.tariffDisplay} per visit (${cfg.quoteDisplay} today)`),
      h("dt", {}, "RP ID"),
      h("dd", { class: "mono" }, cfg.rpId),
      ...(cfg.feeSponsor
        ? [h("dt", {}, "Fees paid by"), h("dd", {}, `${cfg.feeSponsor.name} `, link("account", cfg.feeSponsor.account))]
        : []),
    ),
  );
}

async function route(): Promise<void> {
  window.clearInterval(ticker);
  ticker = undefined;
  const page = location.hash.replace(/^#\/?/, "") || "visit";
  if (page === "enroll") await renderEnroll();
  else if (page === "result") renderResult();
  else if (page === "payouts") await renderPayouts();
  else if (page === "outcomes") await renderOutcomes();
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
