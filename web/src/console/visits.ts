import type { PaidVisit, Patient } from "../api.ts";
import { createCardCredential, signWithCard } from "../card.ts";
import { careCard, short } from "../shared.ts";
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

const last = new Map<boolean, PaidVisit>();
const selected = new Map<boolean, string>();
export function clearVisit(local: boolean) {
  last.delete(local);
  selected.delete(local);
  unseen.delete(local);
}

/** How a payment ended after its page was left, until the receipt is opened or another visit starts. */
export const unseen = new Map<boolean, { paid: PaidVisit } | { error: unknown }>();
export const VISIT_ENDED = "visit-ended";
function endedElsewhere(local: boolean, ended: { paid: PaidVisit } | { error: unknown }) {
  unseen.set(local, ended);
  window.dispatchEvent(new Event(VISIT_ENDED));
}

function via(ctx: Context, p: Patient) {
  const { t } = ctx;
  return p.caregiver ? t("Caregiver’s card", "Kartu pendamping") : t("Patient’s card", "Kartu pasien");
}

function identity(ctx: Context, p: Patient) {
  return box(
    "patient-info",
    h("strong", { class: "choice-label" }, labelFor(ctx.t, p.label)),
    h("span", { class: "code" }, short(p.handle, 6)),
    p.caregiver && h("span", { class: "via" }, glyph("people", 15), via(ctx, p)),
  );
}

function patientTitle(ctx: Context, count: number) {
  return box(
    "head-line",
    h("h2", {}, ctx.t("Select a patient", "Pilih pasien"), " ", h("span", { class: "count" }, String(count))),
    a(ctx.link("enroll"), "text-link", glyph("plus", 16), ctx.t("Enroll", "Daftar")),
  );
}

export function split(upfront: number) {
  const bar = box("split");
  bar.style.setProperty("--share", String(upfront) + "%");
  return bar;
}

export async function visit(ctx: Context) {
  const { local, client, link, host, t, ready, cfg } = ctx;
  const patients = (await client.patients()).reverse();
  const heading = title(t("Field work · Kader", "Tugas kader"), t("New visit", "Kunjungan baru"));
  if (!patients.length) {
    host.replaceChildren(
      heading,
      box(
        "panel",
        empty(
          t("No cards enrolled yet.", "Belum ada kartu terdaftar."),
          a(link("enroll"), "btn primary", t("Enroll the first card", "Daftarkan kartu pertama")),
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
    box("tap-area", help, submit),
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
    if (p) selected.set(local, p.handle);
    submit.disabled = !p || !ready;
    submit.replaceChildren(
      glyph("waves", 23),
      local ? t("Simulate card tap", "Simulasikan tap") : t("Tap patient card", "Tempelkan kartu pasien"),
    );
    summary.replaceChildren(
      glyph(p?.caregiver ? "people" : "card", 22),
      h("strong", {}, p ? labelFor(t, p.label) : t("Select a patient", "Pilih pasien")),
      h("span", {}, p ? via(ctx, p) : ""),
    );
    help.textContent = !p
      ? ""
      : local
        ? t("Simulated card", "Kartu simulasi")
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
  const saved = rows.find((r) => r.p.handle === selected.get(local)) ?? rows[0]!;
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
  submit.onclick = () => {
    const p = current;
    if (!p) return;
    void run(ctx, [submit], status, t("Preparing the visit…", "Menyiapkan kunjungan…"), async () => {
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
      unseen.delete(local);
      window.dispatchEvent(new Event(VISIT_ENDED));
      try {
        setStep(0);
        const challenge = await client.challenge(p.handle, Number(service.value));
        if (ctx.signal.aborted) return;
        setStep(1);
        status.replaceChildren(
          loading(
            t,
            local
              ? t("Simulating tap…", "Menyimulasikan tap…")
              : t(
                  "Follow the browser prompt to tap the card or touch the USB key.",
                  "Ikuti petunjuk peramban untuk menempelkan kartu atau menyentuh kunci USB.",
                ),
          ),
        );
        const assertion = await readCard(ctx, challenge);
        if (ctx.signal.aborted) return;
        setStep(2);
        paying = true;
        status.replaceChildren(loading(t, t("Checking the tap and payment…", "Memeriksa tap dan pembayaran…")));
        const paid = await client.submit({ nonce: challenge.nonce, ...assertion });
        last.set(local, paid);
        if (selected.get(local) === p.handle) selected.delete(local);
        if (ctx.signal.aborted) endedElsewhere(local, { paid });
        else location.hash = link("result");
      } catch (err) {
        if (paying && ctx.signal.aborted) endedElsewhere(local, { error: err });
        throw err;
      } finally {
        input.disabled = choices.disabled = service.disabled = false;
        progress.hidden = true;
      }
    });
  };
}

export async function readCard(ctx: Context, challenge: Parameters<typeof signWithCard>[0]) {
  if (!ctx.local) return signWithCard(challenge);
  await new Promise((resolve) => window.setTimeout(resolve, 320));
  return { authenticatorData: "", clientDataJSON: "", signatureDer: "" };
}

export function result(ctx: Context) {
  const { local, host, t, link, cfg, client } = ctx;
  const p = last.get(local);
  if (!p) {
    location.replace(link("visit"));
    return;
  }
  unseen.delete(local);
  const replay = action("text-link", glyph("replay", 17), t("Replay this signature", "Kirim ulang tanda tangan"));
  const out = statusBox();
  replay.onclick = () =>
    void run(ctx, [replay], out, t("Checking the duplicate…", "Memeriksa duplikat…"), async () => {
      const r = await client.replay();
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
        h("p", {}, `${labelFor(t, p.patientLabel)} · Kader ${local ? "01" : short(p.kader)}`),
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
          a(link("payouts"), "btn primary", t("Payouts and audits", "Pembayaran dan audit"), glyph("arrow", 17)),
          a(link("visit"), "btn outline", t("New visit", "Kunjungan baru")),
        ),
        box(
          "replay",
          replay,
          out,
          !local &&
            hint(
              t(
                "Replay submits the console’s most recent signed visit again on testnet.",
                "Uji ulang mengirim kembali kunjungan terakhir yang ditandatangani di konsol ke testnet.",
              ),
            ),
        ),
      ),
    ),
  );
}

export async function enroll(ctx: Context) {
  const { host, t, link, local, client, ready, cfg } = ctx;
  const own = action("btn primary", glyph("card"), t("Enroll a new card", "Daftarkan kartu baru"));
  const caregiver = action(
    "btn outline",
    glyph("people"),
    t("Enroll with a caregiver's card", "Daftar dengan kartu pendamping"),
  );
  const out = statusBox();
  own.disabled = caregiver.disabled = !ready;
  const cards = box("stack");
  const refresh = async () => {
    const patients = (await client.patients()).reverse();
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
  function register(viaCaregiver: boolean) {
    void run(
      ctx,
      [own, caregiver],
      out,
      local
        ? t("Simulating enrollment…", "Menyimulasikan pendaftaran…")
        : t("Tap the new card or touch the USB key…", "Tempelkan kartu baru atau sentuh kunci USB…"),
      async () => {
        const key = local ? { credentialId: "", publicKeySpki: "" } : await createCardCredential(cfg.rpId);
        if (ctx.signal.aborted) return;
        if (!local)
          out.replaceChildren(
            loading(
              t,
              viaCaregiver
                ? t("Creating patient and caregiver accounts…", "Membuat akun pasien dan pendamping…")
                : t("Registering on testnet…", "Mendaftarkan di testnet…"),
            ),
          );
        const r = await client.enroll(key.credentialId, key.publicKeySpki, viaCaregiver);
        if (ctx.signal.aborted) return;
        selected.set(local, r.handle);
        const account = (id: string) => external(`${cfg.explorer}/contract/${id}`, short(id));
        out.replaceChildren(
          success(
            ctx,
            t("Enrolled as ", "Terdaftar sebagai ") + labelFor(t, r.label),
            r,
            r.caregiver && h("p", {}, t("Patient account ", "Akun pasien "), account(r.caregiver.account)),
            r.caregiver && h("p", {}, t("Caregiver account ", "Akun pendamping "), account(r.caregiver.cardAccount)),
            a(link("visit"), "text-link", t("Start a visit", "Mulai kunjungan"), glyph("arrow", 16)),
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
