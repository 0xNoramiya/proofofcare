import { api, type PaidVisit, type Patient } from "../api.ts";
import { createCardCredential } from "../card.ts";
import { careCard, short } from "../shared.ts";
import { enrollTestCard, holdsTestCard, tap } from "../testcard.ts";
import {
  a,
  action,
  art,
  box,
  empty,
  external,
  glyph,
  h,
  hint,
  labelFor,
  loading,
  run,
  searchField,
  statusBox,
  success,
  time,
  title,
  tx,
  type Context,
} from "./ui.ts";

let last: PaidVisit | undefined;
let selected: string | undefined;

/** How a payment ended after its page was left, until the receipt is opened or another visit starts. */
type Ended = { paid: PaidVisit } | { error: unknown };
export let unseen: Ended | undefined;
export const VISIT_ENDED = "visit-ended";
function setUnseen(ended?: Ended) {
  unseen = ended;
  window.dispatchEvent(new Event(VISIT_ENDED));
}

function via(ctx: Context, p: Patient) {
  const { t } = ctx;
  return p.caregiver ? t("Caregiver’s card", "Kartu pendamping") : t("Patient’s card", "Kartu pasien");
}

function cardTag(ctx: Context, p: Patient) {
  const { t } = ctx;
  if (!p.caregiver && !p.testCard) return null;
  const test = holdsTestCard(p.credentialId) ? t("Your test card", "Kartu uji Anda") : t("Test card", "Kartu uji");
  return h("span", { class: "via" }, p.caregiver && glyph("people", 15), p.testCard ? test : via(ctx, p));
}

function identity(ctx: Context, p: Patient) {
  return box(
    "patient-info",
    h("strong", { class: "choice-label" }, labelFor(ctx.t, p.label)),
    h("span", { class: "code" }, short(p.handle, 6)),
    cardTag(ctx, p),
  );
}

function patientTitle(ctx: Context, count: number) {
  return box(
    "head-line",
    h("h2", {}, ctx.t("Select a patient", "Pilih pasien"), " ", h("span", { class: "count" }, String(count))),
    a("#/enroll", "text-link", glyph("plus", 16), ctx.t("Enroll", "Daftar")),
  );
}

export function split(upfront: number) {
  const bar = box("split");
  bar.style.setProperty("--share", String(upfront) + "%");
  return bar;
}

export async function visit(ctx: Context) {
  const { host, t, ready, cfg } = ctx;
  // Newest first, with this browser's own test cards on top.
  const enrolled = (await api.patients()).reverse();
  const patients = [true, false].flatMap((own) => enrolled.filter((p) => holdsTestCard(p.credentialId) === own));
  const heading = title(t("Field work · Kader", "Tugas kader"), t("New visit", "Kunjungan baru"));
  if (!patients.length) {
    host.replaceChildren(
      heading,
      box(
        "panel",
        empty(
          t("No cards enrolled yet.", "Belum ada kartu terdaftar."),
          a("#/enroll", "btn primary", t("Enroll the first card", "Daftarkan kartu pertama")),
        ),
      ),
    );
    return;
  }
  const choices = h("fieldset", { class: "choices" }, h("legend", { class: "sr" }, t("Patient", "Pasien")));
  const { field, input } = searchField(t);
  const status = statusBox();
  const progress = h("ol", { class: "progress-list", "aria-live": "polite", hidden: true });
  const summary = box("selection");
  const help = hint("");
  const submit = action("btn primary main-cta");
  const hasTestCard = patients.some((p) => holdsTestCard(p.credentialId));
  const makeTestCard = action(
    hasTestCard ? "text-link" : "btn outline",
    glyph("plus", 16),
    hasTestCard
      ? t("Make another test card", "Buat kartu uji lain")
      : t("No card or key? Make a test card", "Tidak punya kartu atau kunci? Buat kartu uji"),
  );
  const form = h("form", { class: "two-panels visit-layout" });
  const service = h("input", { type: "hidden", id: "service", name: "service", value: "1" });
  const contents = box(
    "visit-terms",
    summary,
    box("visit-service", service, glyph("visit", 18), t("TB treatment-support visit", "Kunjungan pendampingan TBC")),
    box("tariff", h("span", {}, t("Visit tariff", "Tarif kunjungan")), h("strong", {}, cfg.tariffDisplay)),
    split(cfg.upfrontPercent),
    box(
      "split-labels",
      h("span", {}, `${cfg.upfrontPercent}% ${t("paid now", "langsung")}`),
      h("span", {}, `${100 - cfg.upfrontPercent}% ${t("held", "ditahan")}`),
    ),
    box("tap-area", help, submit, makeTestCard),
    progress,
    status,
  );
  const side = box("panel visit-note", box("arrival"), contents);
  const missing = empty(t("No matching patient. Try the card code.", "Pasien tidak ditemukan. Coba kode kartu."));
  missing.hidden = true;
  const group = box("panel patient-panel", patientTitle(ctx, patients.length), field, choices, missing);
  form.append(group, side);
  host.replaceChildren(heading, form);
  let current: Patient | undefined;
  function select(p?: Patient) {
    current = p;
    if (p) selected = p.handle;
    const own = Boolean(p && holdsTestCard(p.credentialId));
    const elsewhere = Boolean(p?.testCard && !own);
    submit.disabled = !p || elsewhere || !(ready || own);
    submit.replaceChildren(
      glyph("waves", 23),
      own ? t("Tap test card", "Tempelkan kartu uji") : t("Tap patient card", "Tempelkan kartu pasien"),
    );
    summary.replaceChildren(
      glyph(p?.caregiver ? "people" : "card", 22),
      h("strong", {}, p ? labelFor(t, p.label) : t("Select a patient", "Pilih pasien")),
      h("span", {}, p ? via(ctx, p) : ""),
    );
    help.textContent = !p
      ? ""
      : own
        ? t(
            "This browser holds the test card and signs when you press the button. The contract checks it like any card.",
            "Peramban ini menyimpan kartu uji dan menandatangani saat tombol ditekan. Kontrak memeriksanya seperti kartu biasa.",
          )
        : elsewhere
          ? t(
              "This test card was made in another browser. Make your own to record a visit.",
              "Kartu uji ini dibuat di peramban lain. Buat kartu uji sendiri untuk mencatat kunjungan.",
            )
          : p.caregiver
            ? t(
                "Ask the caregiver to tap their registered card or touch their USB key.",
                "Minta pendamping menempelkan kartu terdaftar atau menyentuh kunci USB.",
              )
            : t(
                "Ask the patient to tap their card on this phone or touch the USB key.",
                "Minta pasien menempelkan kartu di ponsel ini atau menyentuh kunci USB.",
              );
    status.replaceChildren();
    progress.hidden = true;
  }
  const rows = patients.map((p) => {
    const radio = h("input", { type: "radio", name: "patient", value: p.handle });
    const row = h("label", { class: "choice" }, radio, identity(ctx, p));
    radio.onchange = () => select(p);
    choices.append(row);
    return { p, radio, row };
  });
  const saved = rows.find((r) => r.p.handle === selected) ?? rows[0]!;
  saved.radio.checked = true;
  select(saved.p);
  if (saved.row.offsetTop > choices.clientHeight) choices.scrollTop = saved.row.offsetTop;
  input.oninput = () => {
    let count = 0;
    for (const { row, radio, p } of rows) {
      row.hidden = !`${labelFor(t, p.label)} ${p.handle}`.toLowerCase().includes(input.value.toLowerCase().trim());
      if (!row.hidden) count++;
      if (row.hidden && radio.checked) {
        radio.checked = false;
        select();
      }
    }
    missing.hidden = count > 0;
    choices.hidden = !count;
  };
  form.onsubmit = (e) => e.preventDefault();
  makeTestCard.onclick = () =>
    void run(ctx, [makeTestCard, submit], status, enrollingTestCard(ctx), async () => {
      const made = await enrollTestCard();
      selected = made.handle;
      ctx.refresh();
    });
  submit.onclick = () => {
    const p = current;
    if (!p) return;
    void run(ctx, [submit, makeTestCard], status, t("Preparing the visit…", "Menyiapkan kunjungan…"), async () => {
      input.disabled = choices.disabled = service.disabled = true;
      const steps = [
        t("Visit request", "Permintaan kunjungan"),
        p.caregiver ? t("Caregiver tap", "Tap pendamping") : t("Patient tap", "Tap pasien"),
        t("Payment", "Pembayaran"),
      ];
      const setStep = (n: number) => {
        progress.hidden = false;
        progress.replaceChildren(
          ...steps.map((s, i) =>
            h("li", { "aria-current": i === n ? "step" : false }, i < n ? glyph("check", 15) : String(i + 1), " ", s),
          ),
        );
      };
      let paying = false;
      setUnseen();
      try {
        setStep(0);
        const challenge = await api.challenge(p.handle, Number(service.value));
        if (ctx.signal.aborted) return;
        setStep(1);
        status.replaceChildren(
          loading(
            t,
            t(
              "Follow the browser prompt to tap the card or touch the USB key.",
              "Ikuti petunjuk peramban untuk menempelkan kartu atau menyentuh kunci USB.",
            ),
          ),
        );
        const assertion = await tap(challenge);
        if (ctx.signal.aborted) return;
        setStep(2);
        paying = true;
        status.replaceChildren(loading(t, t("Checking the tap and payment…", "Memeriksa tap dan pembayaran…")));
        const paid = await api.submit({ nonce: challenge.nonce, ...assertion });
        last = paid;
        if (selected === p.handle) selected = undefined;
        if (ctx.signal.aborted) setUnseen({ paid });
        else location.hash = "#/result";
      } catch (err) {
        if (paying && ctx.signal.aborted) setUnseen({ error: err });
        throw err;
      } finally {
        input.disabled = choices.disabled = service.disabled = false;
        progress.hidden = true;
      }
    });
  };
}

const enrollingTestCard = ({ t }: Context) =>
  t("Registering a test card on testnet…", "Mendaftarkan kartu uji di testnet…");

export function result(ctx: Context) {
  const { host, t, cfg } = ctx;
  const p = last;
  if (!p) {
    location.replace("#/visit");
    return;
  }
  setUnseen();
  const replay = action("text-link", glyph("replay", 17), t("Replay this signature", "Kirim ulang tanda tangan"));
  const out = statusBox();
  replay.onclick = () =>
    void run(ctx, [replay], out, t("Checking the duplicate…", "Memeriksa duplikat…"), async () => {
      const r = await api.replay(p.nonce);
      if (!r.rejected) throw new Error("Unexpected replay result");
      replay.remove();
      out.replaceChildren(
        box(
          "rejected",
          glyph("shield", 22),
          box(
            "",
            h(
              "strong",
              {},
              `${t("Rejected: ", "Ditolak: ")}${r.error.name}${r.error.code === undefined ? "" : ` (#${r.error.code})`}`,
            ),
            hint(
              t(
                "The signature was already used. No second payment.",
                "Tanda tangan sudah dipakai. Tidak ada pembayaran kedua.",
              ),
            ),
            r.onChain && tx(r.onChain.explorerUrl, r.onChain.txHash),
          ),
        ),
      );
    });
  const audit = p.audit
    ? t(
        "Selected. An auditor must see the same card tapped again before the deadline.",
        "Terpilih. Auditor harus menyaksikan tap kartu yang sama sebelum batas waktu.",
      )
    : t("No audit. Settle the held amount after the deadline.", "Tanpa audit. Selesaikan setelah batas waktu.");
  const transaction = tx(p.explorerUrl, p.txHash);
  host.replaceChildren(
    box(
      "panel paid",
      box(
        "payment-head",
        glyph("verified", 38),
        h("p", {}, t("Visit recorded", "Kunjungan tercatat")),
        h("h1", {}, t("Paid ", "Dibayar "), p.upfrontDisplay),
        h("p", {}, `${labelFor(t, p.patientLabel)} · Kader ${short(p.kader)}`),
      ),
      box(
        "receipt-content",
        split(cfg.upfrontPercent),
        h(
          "dl",
          { class: "list-facts facts" },
          h("dt", {}, t("Tariff", "Tarif")),
          h("dd", {}, `${p.tariffDisplay} = ${p.totalDisplay}`),
          h("dt", {}, t("Held", "Ditahan")),
          h("dd", {}, p.heldDisplay),
          h("dt", {}, t("Deadline", "Batas waktu")),
          h("dd", {}, time(p.due)),
          h("dt", {}, "Audit"),
          h("dd", { "data-audit": p.audit ? "drawn" : "not-drawn" }, audit),
          h("dt", {}, t("Kader balance", "Saldo kader")),
          h("dd", { class: "num" }, `${p.kaderBalanceBeforeDisplay} → ${p.kaderBalanceAfterDisplay}`),
          transaction && h("dt", {}, t("Transaction", "Transaksi")),
          transaction && h("dd", {}, transaction),
        ),
        box(
          "actions",
          a("#/payouts", "btn primary", t("Payouts and audits", "Pembayaran dan audit"), glyph("arrow", 17)),
          a("#/visit", "btn outline", t("New visit", "Kunjungan baru")),
        ),
        box(
          "replay",
          replay,
          out,
          hint(
            t(
              "Replay submits this signed visit again on testnet.",
              "Uji ulang mengirim kembali kunjungan yang sudah ditandatangani ini ke testnet.",
            ),
          ),
        ),
      ),
    ),
  );
}

export async function enroll(ctx: Context) {
  const { host, t, ready, cfg } = ctx;
  const own = action("btn primary", glyph("card"), t("Enroll a new card", "Daftarkan kartu baru"));
  const caregiver = action(
    "btn outline",
    glyph("people"),
    t("Enroll with a caregiver’s card", "Daftar dengan kartu pendamping"),
  );
  const test = action("btn outline", glyph("plus"), t("Use a test card", "Gunakan kartu uji"));
  const testCaregiver = action(
    "text-link",
    glyph("people", 17),
    t("Use a test card as the caregiver’s", "Gunakan kartu uji sebagai kartu pendamping"),
  );
  const out = statusBox();
  own.disabled = caregiver.disabled = !ready;
  const cards = box("stack");
  const refresh = async () => {
    const patients = (await api.patients()).reverse();
    const { field, input } = searchField(t);
    const list = h("ul", { class: "enrollment-list" });
    const showMore = action("text-link", t("Show more", "Tampilkan lagi"));
    let limit = 10;
    const draw = () => {
      const shown = patients.filter((p) =>
        `${labelFor(t, p.label)} ${p.handle}`.toLowerCase().includes(input.value.trim().toLowerCase()),
      );
      showMore.hidden = shown.length <= limit;
      list.replaceChildren(
        ...shown
          .slice(0, limit)
          .map((p) => h("li", {}, identity(ctx, p), tx(`${cfg.explorer}/tx/${p.enrollTx}`, p.enrollTx))),
      );
      if (!shown.length) list.append(h("li", {}, hint(t("No matching cards.", "Tidak ada kartu yang cocok."))));
    };
    input.oninput = () => {
      limit = 10;
      draw();
    };
    showMore.onclick = () => {
      limit += 10;
      draw();
    };
    cards.replaceChildren(
      box(
        "head-line",
        h("h2", {}, t("Enrolled cards", "Kartu terdaftar")),
        h("span", { class: "count" }, String(patients.length)),
      ),
    );
    if (!patients.length) {
      cards.append(empty(t("No cards yet. Enroll the first card.", "Belum ada kartu. Daftarkan kartu pertama.")));
      return;
    }
    cards.append(field, list, showMore);
    draw();
  };
  function register(viaCaregiver: boolean, testCard = false) {
    void run(
      ctx,
      [own, caregiver, test, testCaregiver],
      out,
      testCard
        ? enrollingTestCard(ctx)
        : t("Tap the new card or touch the USB key…", "Tempelkan kartu baru atau sentuh kunci USB…"),
      async () => {
        const key = testCard ? undefined : await createCardCredential(cfg.rpId);
        if (ctx.signal.aborted) return;
        if (viaCaregiver || key)
          out.replaceChildren(
            loading(
              t,
              viaCaregiver
                ? t("Creating patient and caregiver accounts…", "Membuat akun pasien dan pendamping…")
                : t("Registering on testnet…", "Mendaftarkan di testnet…"),
            ),
          );
        const r = await (key ? api.enroll(key, { caregiver: viaCaregiver }) : enrollTestCard(viaCaregiver));
        selected = r.handle;
        if (ctx.signal.aborted) return;
        const account = (id: string) => external(`${cfg.explorer}/contract/${id}`, short(id));
        out.replaceChildren(
          success(
            ctx,
            t("Enrolled as ", "Terdaftar sebagai ") + labelFor(t, r.label),
            r,
            r.caregiver && h("p", {}, t("Patient account ", "Akun pasien "), account(r.caregiver.account)),
            r.caregiver && h("p", {}, t("Caregiver account ", "Akun pendamping "), account(r.caregiver.cardAccount)),
            a("#/visit", "text-link", t("Start a visit", "Mulai kunjungan"), glyph("arrow", 16)),
          ),
        );
        await refresh().catch(() =>
          cards.replaceChildren(
            hint(t("Reopen enrollment to refresh the list.", "Buka kembali pendaftaran untuk memuat ulang.")),
          ),
        );
      },
    );
  }
  own.onclick = () => register(false);
  caregiver.onclick = () => register(true);
  test.onclick = () => register(false, true);
  testCaregiver.onclick = () => register(true, true);
  cards.append(loading(t));
  host.replaceChildren(
    title(t("Puskesmas · Enrollment desk", "Puskesmas · Meja pendaftaran"), t("Enroll a card", "Daftarkan kartu")),
    box(
      "two-panels",
      box(
        "panel enroll-panel",
        box("enroll-art", art(careCard(t))),
        box(
          "enroll-content",
          h("h2", {}, t("Who will tap?", "Siapa yang akan menempelkan kartu?")),
          hint(
            t(
              "Use a FIDO2 NFC card or USB key. A caregiver can tap for a patient who needs help, for visits and audits only.",
              "Gunakan kartu NFC FIDO2 atau kunci USB. Pendamping dapat mewakili pasien yang membutuhkan bantuan, khusus kunjungan dan audit.",
            ),
          ),
          own,
          caregiver,
          box(
            "test-card",
            h("h3", {}, t("No card or key?", "Tidak punya kartu atau kunci?")),
            hint(
              t(
                "A test card is a key this browser makes and keeps. It signs like a FIDO2 card, and the testnet transactions are real.",
                "Kartu uji adalah kunci yang dibuat dan disimpan peramban ini. Cara menandatanganinya seperti kartu FIDO2 dan transaksinya nyata di testnet.",
              ),
            ),
            test,
            testCaregiver,
          ),
          out,
          hint(
            t(
              "A random handle and a label are assigned. No name or ID is needed.",
              "Kode acak dan label dibuat otomatis. Nama atau NIK tidak diperlukan.",
            ),
          ),
        ),
      ),
      box("panel", cards),
    ),
  );
  await refresh();
}
