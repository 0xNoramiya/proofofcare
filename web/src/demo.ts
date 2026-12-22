import "./console/console.css";
import "./demo.css";
import { api, type EnrollResult, type PaidVisit, type ReplayResult, type TxResult } from "./api.ts";
import { action, art, box, errorBox, glyph, h, labelFor, LEDGER_LAG, loading, tx } from "./console/ui.ts";
import { icon } from "./icons.ts";
import { brand, language, careCard, translate, type Lang, type Translator } from "./shared.ts";
import { enrollTestCard, tap } from "./testcard.ts";

// A guided visit with a test card. Every step after the first is the result of a
// transaction on Stellar testnet, sent by the console server.
interface Visit {
  step: number;
  card?: EnrollResult;
  paid?: PaidVisit;
  /** End of the audit window on this device's clock, unix seconds. */
  due: number;
  replay?: ReplayResult;
  review?: TxResult;
}

const SERVICE_TB_VISIT = 1;
const start = (): Visit => ({ step: 0, due: 0 });

// Kept outside the page: a payment goes on when the language changes or the page is left.
let visit = start();
let working: [en: string, id: string] | undefined;
let failure: unknown;
let changed: (focus: boolean) => void = () => {};

/** Runs one action at a time. `say` tells the visitor what it is waiting for. */
async function perform(work: (say: (en: string, id: string) => void) => Promise<void>) {
  if (working) return;
  const { step } = visit;
  failure = undefined;
  const say = (en: string, id: string) => {
    working = [en, id];
    changed(false);
  };
  try {
    await work(say);
  } catch (e) {
    failure = e;
  }
  working = undefined;
  changed(visit.step !== step);
}

const firstTap = () =>
  perform(async (say) => {
    say("Registering your test card on testnet…", "Mendaftarkan kartu uji Anda di testnet…");
    visit.card ??= await enrollTestCard();
    say("Preparing the visit…", "Menyiapkan kunjungan…");
    const request = await api.challenge(visit.card.handle, SERVICE_TB_VISIT);
    const signature = await tap(request);
    say("Card signed. Paying the worker…", "Kartu menandatangani. Membayar kader…");
    const paid = await api.submit({ nonce: request.nonce, ...signature });
    Object.assign(visit, { paid, due: Date.now() / 1000 + paid.due - paid.now, step: 1 });
  });

const replay = (paid: PaidVisit) =>
  perform(async (say) => {
    say("Sending the same signature again…", "Mengirim tanda tangan yang sama lagi…");
    visit.replay = await api.replay(paid.nonce);
  });

const auditTap = (paid: PaidVisit) =>
  perform(async (say) => {
    say("Checking the second tap…", "Memeriksa tap kedua…");
    const signature = await tap(await api.auditChallenge(paid.nonce));
    const review = await api.passAudit({ nonce: paid.nonce, ...signature });
    Object.assign(visit, { review: { ...review, status: "Released" }, step: 4 });
  });

const settle = (paid: PaidVisit) =>
  perform(async (say) => {
    say("Settling the visit…", "Menyelesaikan kunjungan…");
    Object.assign(visit, { review: await api.settle(paid.nonce), step: 4 });
  });

/** What the review step waits for: a tap, the end of the window, or a settlement. */
function phase(paid: PaidVisit): "tap" | "wait" | "settle" {
  const left = visit.due - Date.now() / 1000;
  if (paid.audit && left > 0) return "tap";
  return left > -LEDGER_LAG ? "wait" : "settle";
}

function device(t: Translator, audit: boolean) {
  return art(`<div class="scene tap-scene">
    <div class="device" aria-hidden="true">
      <div class="speaker"></div>
      <img width="30" height="30" src="/mark.svg" alt=""/>
      <span>${audit ? t("Audit check", "Pemeriksaan") : t("New visit", "Kunjungan baru")}</span>
      <div class="reader">${icon("waves", 56)}</div>
      <b>${audit ? t("Tap again", "Tap lagi") : t("Ready to tap", "Siap membaca")}</b>
      <span>${t("Test card", "Kartu uji")}</span>
      <div class="device-rule"></div>
    </div>
    <button class="tap-card" type="button" data-do="tap"><span class="sr">${t("Tap the test card", "Tempelkan kartu uji")} · </span>${careCard(t)}</button>
    <span class="tap-hint">${icon("waves", 18)} ${t("Tap the card or drag it to the phone", "Ketuk kartu atau geser ke ponsel")}</span>
    <span class="tap-flash">${icon("check", 54)}</span>
  </div>`);
}

function ticket(t: Translator, { step, card, paid, replay, review }: Visit) {
  if (!card || !paid) return null;
  const row = (label: string, value: string | Node | null) =>
    value && box("stub-row", h("span", {}, label), h("b", {}, value));
  const link = (label: string, r?: { explorerUrl: string; txHash: string }) =>
    r ? row(label, tx(r.explorerUrl, r.txHash)) : null;
  const checks = [
    t("Enrolled card signed", "Kartu terdaftar menandatangani"),
    t("Worker and date match", "Kader dan tanggal sesuai"),
    t("No earlier visit today", "Belum ada kunjungan hari ini"),
  ];
  const returned = review?.status === "Failed";
  const heldRow = !review
    ? t("Held for review", "Ditahan untuk audit")
    : returned
      ? t("Back to program", "Kembali ke program")
      : t("Released to kader", "Dicairkan ke kader");
  const total = returned ? paid.upfrontDisplay : paid.totalDisplay;
  const [amount, unit] = total.split(" ");
  const contents =
    step === 1
      ? [
          h("div", { class: "stub-check" }, glyph("verified", 46)),
          h("h2", {}, t("Card verified", "Kartu terverifikasi")),
          ...checks.map((c) => box("check-row", glyph("check"), ` ${c}`)),
          link(t("Enrolled", "Pendaftaran"), card),
          link(t("Visit paid", "Kunjungan dibayar"), paid),
        ]
      : [
          box("stub-value", `${amount} `, h("small", {}, unit)),
          h(
            "p",
            {},
            review
              ? t("Total paid to the worker", "Total dibayar ke kader")
              : t(`Test value of ${paid.tariffDisplay}`, `Nilai uji ${paid.tariffDisplay}`),
          ),
          box(
            `allocation${review && !returned ? " complete" : ""}`,
            h("span", {}, "70%"),
            h("span", {}, "30%"),
          ),
          row(t("Paid to kader", "Dibayar ke kader"), paid.upfrontDisplay),
          row(heldRow, paid.heldDisplay),
          link(t("Visit paid", "Kunjungan dibayar"), paid),
          step === 4 && link(t("Duplicate refused", "Duplikat ditolak"), replay?.onChain),
          link(returned || !paid.audit ? t("Settled", "Diselesaikan") : t("Audit passed", "Audit lolos"), review),
        ];
  return box(
    "scene",
    box(
      "stub",
      box(
        "stub-head",
        art(`<img src="/mark.svg" alt="" width="32" height="32"/>`),
        h("span", {}, `${t("Visit", "Kunjungan")} · ${labelFor(t, card.label)}`),
      ),
      ...contents,
      box("stub-foot", t("TEST CARD", "KARTU UJI"), h("span", {}, "STELLAR TESTNET")),
    ),
  );
}

/** The words of each step. */
function copy(t: Translator): { title: string; text: string; small?: string } {
  const { step, paid, review } = visit;
  if (step === 0 || !paid)
    return {
      title: t("Make the first tap.", "Tempelkan kartu."),
      text: t(
        "A community health worker (kader) starts a TB support visit, and you’re the patient. This test card is a key your browser makes. Tap it to sign the visit. The contract checks the signature and pays the worker on Stellar testnet.",
        "Kader memulai kunjungan pendampingan TBC dan Anda berperan sebagai pasien. Kartu uji ini adalah kunci yang dibuat peramban Anda. Tempelkan untuk menandatangani kunjungan. Kontrak memeriksa tanda tangan lalu membayar kader di Stellar testnet.",
      ),
    };
  if (step === 1)
    return {
      title: t("What did the tap prove?", "Apa bukti dari tap?"),
      text: t(
        "The registered card signed today’s visit for this worker. The contract accepts that signature once. It still can’t tell who held the card or what care took place.",
        "Kartu terdaftar menandatangani kunjungan hari ini untuk kader ini. Kontrak hanya menerima tanda tangan itu satu kali. Siapa pemegangnya dan layanan yang diberikan tetap perlu diperiksa.",
      ),
    };
  if (step === 2)
    return {
      title: t("The worker gets paid.", "Kader menerima bayaran."),
      text: t(
        "The kader received 70% of the tariff in the same transaction as the tap. The other 30% is held in the contract until the review ends.",
        "Kader menerima 70% tarif dalam transaksi yang sama dengan tap. Sisanya 30% ditahan di kontrak sampai peninjauan selesai.",
      ),
      small: paid.audit
        ? t(
            "The contract draws half of the visits at random for an audit. This one was drawn.",
            "Kontrak memilih separuh kunjungan secara acak untuk diaudit. Kunjungan ini terpilih.",
          )
        : t(
            "The contract draws half of the visits at random for an audit. This one was not drawn.",
            "Kontrak memilih separuh kunjungan secara acak untuk diaudit. Kunjungan ini tidak terpilih.",
          ),
    };
  if (step === 3) {
    if (!paid.audit)
      return {
        title: t("No second tap needed.", "Tidak perlu tap kedua."),
        text: t(
          "This visit was not drawn for audit. When the two-minute window ends, anyone can release the held 30% to the worker.",
          "Kunjungan ini tidak terpilih untuk audit. Setelah dua menit berakhir, siapa pun dapat mencairkan 30% yang ditahan ke kader.",
        ),
      };
    if (phase(paid) !== "tap")
      return {
        title: t("The window closed.", "Waktu audit habis."),
        text: t(
          "No second tap came in time. Settling the visit now returns the held 30% to the program.",
          "Tap kedua tidak dilakukan tepat waktu. Penyelesaian kunjungan akan mengembalikan 30% yang ditahan ke program.",
        ),
      };
    return {
      title: t("One more tap.", "Tempelkan lagi."),
      text: t(
        "An auditor needs to see the same card tapped again within two minutes. Tap again to release the held 30%, or let the time run out to see it go back to the program.",
        "Auditor perlu menyaksikan kartu yang sama ditempelkan lagi dalam dua menit. Tempelkan lagi untuk mencairkan 30% yang ditahan, atau biarkan waktu habis agar dana kembali ke program.",
      ),
    };
  }
  if (review?.status === "Failed")
    return {
      title: t("The hold goes back.", "Dana kembali ke program."),
      text: t(
        "The window closed without a second tap, so the program recovered the held 30%. The worker keeps the first payment.",
        "Waktu habis tanpa tap kedua, sehingga 30% yang ditahan kembali ke program. Kader tetap menerima pembayaran awal.",
      ),
    };
  return {
    title: t("The full share is paid.", "Pembayaran lengkap."),
    text: paid.audit
      ? t(
          "The second tap passed the audit, and the contract released the held 30% to the worker. A clinical outcome would still need a separate attestation.",
          "Tap kedua lolos audit dan kontrak mencairkan 30% sisanya ke kader. Hasil pengobatan tetap memerlukan pengesahan terpisah.",
        )
      : t(
          "The window ended without an audit, and the contract released the held 30% to the worker. A clinical outcome would still need a separate attestation.",
          "Waktu berakhir tanpa audit dan kontrak mencairkan 30% sisanya ke kader. Hasil pengobatan tetap memerlukan pengesahan terpisah.",
        ),
  };
}

function buttons(t: Translator): Array<Node | null> {
  const { step, paid } = visit;
  const main = (does: string, ...label: Array<Node | string>) => {
    const button = action("btn primary", ...label);
    button.dataset.do = does;
    return button;
  };
  const clock = h("p", { class: "demo-clock" });
  if (step === 0 || !paid) return [main("tap", glyph("waves"), t("Tap test card", "Tempelkan kartu uji"))];
  if (step === 1) {
    const again = action("text-link", glyph("replay", 17), t("Try the same signature", "Coba tanda tangan yang sama"));
    again.dataset.do = "replay";
    const { replay } = visit;
    return [
      main("next", t("See the payment", "Lihat pembayaran"), glyph("arrow")),
      replay
        ? h(
            "p",
            { class: "replay-note", role: "status" },
            t(
              `Duplicate blocked (${replay.error.name}). No second payment. `,
              `Duplikat ditolak (${replay.error.name}). Tidak ada pembayaran kedua. `,
            ),
            replay.onChain ? tx(replay.onChain.explorerUrl, replay.onChain.txHash) : null,
          )
        : again,
    ];
  }
  if (step === 2) return [main("next", t("Review the visit", "Tinjau kunjungan"), glyph("arrow"))];
  if (step === 3) {
    if (phase(paid) === "tap") return [main("tap", glyph("waves"), t("Tap for the auditor", "Tap untuk auditor")), clock];
    return [
      main("settle", paid.audit ? t("Settle the visit", "Selesaikan kunjungan") : t("Release the rest", "Cairkan sisanya")),
      clock,
    ];
  }
  return [
    h("a", { class: "btn primary", href: "#/payouts" }, t("See it in the app", "Lihat di aplikasi"), glyph("arrow")),
    h(
      "a",
      { class: "text-link", href: "#/enroll" },
      t("Have a security key? Use it in the app", "Punya kunci keamanan? Pakai di aplikasi"),
      glyph("arrow", 16),
    ),
  ];
}

export function renderDemo(root: HTMLElement, lang: Lang, signal: AbortSignal) {
  const t = translate(lang);
  const steps = [
    t("Visit", "Kunjungan"),
    t("Verify", "Verifikasi"),
    t("Payment", "Bayar"),
    t("Review", "Audit"),
    t("Receipt", "Bukti"),
  ];
  document.title = t("Try a visit", "Coba kunjungan") + " | Proof of Care";
  let drawn: string | undefined;

  /** The review step changes by itself when the window closes. */
  const view = () => [visit.step, visit.step === 3 && visit.paid && phase(visit.paid)].join();

  function draw(focus: boolean) {
    const { step, paid } = visit;
    const tapping = step === 0 || (step === 3 && paid && phase(paid) === "tap");
    const { title, text, small } = copy(t);
    const entering = drawn !== undefined && drawn !== view();
    root.replaceChildren(
      art(`<div class="demo-shell">
      <header class="public-head"><div class="wrap top-row">${brand}
        <div class="head-actions">${language(lang)}<a class="btn outline small" href="#top">${t("Exit demo", "Keluar")} ${icon("close", 16)}</a></div>
      </div></header>
      <main class="demo" tabindex="-1">
        <div class="demo-top">
          <span class="sim-tag test-tag">Stellar testnet</span>
          <button type="button" class="text-link" data-do="restart" ${visit.card ? "" : "hidden"}>${icon("replay", 16)} ${t("New visit", "Kunjungan baru")}</button>
        </div>
        <ol class="demo-steps">${steps.map((s, i) => `<li ${step === i ? 'aria-current="step"' : ""} class="${step >= i ? "reached" : ""}"><span>${i < step ? icon("check", 16) : i + 1}</span>${s}</li>`).join("")}</ol>
        <div class="demo-content${entering ? " enter" : ""}"></div>
        <div class="demo-bottom">${step === 2 || step === 3 ? `<button type="button" class="text-link" data-do="prev">${icon("back", 17)} ${t("Back", "Kembali")}</button>` : ""}
          <span>${t("Test card and test tokens. The transactions are real, on Stellar testnet.", "Kartu uji dan token uji. Transaksinya nyata di Stellar testnet.")}</span></div>
      </main></div>`),
    );
    root.querySelector(".demo-content")!.append(
      box(
        "demo-copy",
        h("h1", { tabindex: "-1" }, title),
        h("p", {}, text),
        step === 0 && box("visit-price", h("span", {}, t("Visit tariff", "Tarif kunjungan")), "Rp 50.000"),
        small && h("p", { class: "demo-small" }, small),
      ),
      tapping ? device(t, step === 3) : (ticket(t, visit) ?? ""),
      box("demo-actions", ...buttons(t), h("div", { class: "demo-status", "aria-live": "polite" })),
    );
    if (tapping) initCard(root, () => act("tap"));
    drawn = view();
    tick();
    if (focus) {
      root.querySelector("h1")!.focus({ preventScroll: true });
      window.scrollTo({ top: 0, behavior: "instant" });
    }
  }

  function showStatus() {
    const status = root.querySelector(".demo-status")!;
    if (working) {
      root.querySelector(".tap-scene")?.classList.add("tapped");
      for (const b of root.querySelectorAll<HTMLButtonElement>("button[data-do]")) b.disabled = true;
      status.replaceChildren(loading(t, t(...working)));
    } else if (failure) status.replaceChildren(errorBox(t, failure));
  }

  function tick() {
    const { step, paid, due } = visit;
    if (step !== 3 || !paid || working) return;
    if (drawn !== view()) {
      const focused = root.contains(document.activeElement);
      draw(false);
      if (focused) root.querySelector("h1")!.focus({ preventScroll: true });
      return;
    }
    const clock = root.querySelector(".demo-clock")!;
    const settling = root.querySelector<HTMLButtonElement>('[data-do="settle"]');
    const left = Math.ceil(due - Date.now() / 1000 + (settling ? LEDGER_LAG : 0));
    if (settling) settling.disabled = left > 0;
    clock.textContent = !settling
      ? t(`The window closes in ${left} s`, `Waktu berakhir dalam ${left} dtk`)
      : left > 0
        ? t(`Ready in ${left} s`, `Siap dalam ${left} dtk`)
        : "";
  }

  function act(name: string | undefined) {
    if (working) return;
    const { paid } = visit;
    if (name === "tap" && !paid) return void firstTap();
    if (name === "tap" && paid) return void auditTap(paid);
    if (name === "replay" && paid) return void replay(paid);
    if (name === "settle" && paid) return void settle(paid);
    if (name === "restart") visit = start();
    else if (name === "prev") visit.step--;
    else if (name === "next") visit.step++;
    else return;
    failure = undefined;
    draw(true);
  }

  changed = (focus) => {
    if (signal.aborted) return;
    if (!working) draw(focus);
    showStatus();
    if (!working && !focus) root.querySelector<HTMLElement>(".demo-actions .primary")?.focus({ preventScroll: true });
  };
  root.addEventListener(
    "click",
    (e) => {
      if (e.target instanceof Element) act(e.target.closest<HTMLElement>("[data-do]")?.dataset.do);
    },
    { signal },
  );
  const timer = window.setInterval(tick, 1000);
  signal.addEventListener(
    "abort",
    () => {
      window.clearInterval(timer);
      // The next visitor to this page starts a new visit; an unfinished one can be continued.
      if (location.hash !== "#/demo" && visit.step === 4) visit = start();
    },
    { once: true },
  );
  draw(true);
  showStatus();
}

function initCard(root: HTMLElement, tap: () => void) {
  const card = root.querySelector<HTMLButtonElement>(".tap-card")!;
  const phone = root.querySelector<HTMLElement>(".device")!;
  let start: PointerEvent | undefined;
  let dragging = false;
  card.onpointerdown = (e) => {
    if (!e.isPrimary || e.button !== 0) return;
    start = e;
    dragging = false;
    card.setPointerCapture(e.pointerId);
  };
  card.onpointermove = (e) => {
    if (start?.pointerId !== e.pointerId) return;
    const dx = e.clientX - start.clientX,
      dy = e.clientY - start.clientY;
    if (!dragging && Math.hypot(dx, dy) < 5) return;
    dragging = true;
    card.style.transition = "none";
    card.style.transform = `translate(${dx}px,${dy}px) rotate(-2deg)`;
  };
  function reset() {
    start = undefined;
    card.style.transition = card.style.transform = "";
  }
  card.onpointercancel = reset;
  card.onpointerup = (e) => {
    if (start?.pointerId !== e.pointerId) return;
    const target = phone.getBoundingClientRect(),
      box = card.getBoundingClientRect();
    reset();
    if (dragging && box.left + box.width / 2 > target.left && box.top < target.bottom && box.bottom > target.top)
      tap();
  };
  card.onclick = (e) => {
    if (dragging && e.detail > 0) e.stopPropagation();
  };
}
