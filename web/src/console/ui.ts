import { ApiError, type AppConfig, type TxResult } from "../api.ts";
import { icon, type Icon } from "../icons.ts";
import { short, type Translator } from "../shared.ts";

export type Child = Node | string | null | undefined | false;
type Attrs = Record<string, string | boolean | ((event: Event) => void)>;

export interface Context {
  t: Translator;
  cfg: AppConfig;
  signal: AbortSignal;
  refresh: () => void;
  host: HTMLElement;
  ready: boolean;
}

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Attrs = {}, ...children: Child[]) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (typeof value === "function") el.addEventListener(key.slice(2), value);
    else if (value !== false) el.setAttribute(key, value === true ? "" : value);
  }
  for (const child of children) if (child !== null && child !== undefined && child !== false) el.append(child);
  return el;
}

// Only for static artwork and translated templates. API values are always text nodes.
export function art(markup: string) {
  const template = document.createElement("template");
  template.innerHTML = markup;
  return template.content;
}
export const glyph = (name: Icon, size?: number) => art(icon(name, size));
export const box = (cls: string, ...content: Child[]) => h("div", { class: cls }, ...content);
export const hint = (text: string) => h("p", { class: "hint" }, text);
export const action = (cls: string, ...text: Child[]) => h("button", { type: "button", class: cls }, ...text);
export const a = (href: string, cls: string, ...text: Child[]) => h("a", { href, class: cls }, ...text);
export const external = (url: string, ...content: Child[]) =>
  h(
    "a",
    { href: url, rel: "noopener noreferrer", target: "_blank", class: "external" },
    ...content,
    glyph("out", 15),
  );
/** Seconds to wait after a deadline: ledger time trails the clock. */
export const LEDGER_LAG = 10;
export const statusBox = () => h("div", { class: "status", "aria-live": "polite" });
export const labelFor = (t: Translator, label: string) => label.replace(/^Patient /, t("Patient ", "Pasien "));
export const time = (s: number) =>
  new Date(s * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });
export const empty = (msg: string, cta?: Child) => box("empty", glyph("info", 24), h("p", {}, msg), cta);
export const title = (role: string, heading: string, other?: Child) =>
  box("page-title", box("titles", h("p", { class: "eyebrow" }, role), h("h1", {}, heading)), other);
export const facts = (rows: [string, Child][]) =>
  h("dl", { class: "list-facts" }, ...rows.flatMap(([key, value]) => [h("dt", {}, key), h("dd", {}, value)]));
export function tx(url: string, hash: string) {
  if (!hash) return null;
  const link = external(url, short(hash, 9));
  link.title = hash;
  return link;
}

export function success(ctx: Context, heading: string, r: TxResult, ...extra: Child[]) {
  return box(
    "success",
    glyph("verified", 23),
    box(
      "",
      h("strong", {}, heading),
      r.kaderBalanceAfterDisplay &&
        hint(
          `${ctx.t("Kader balance", "Saldo kader")}  ${r.kaderBalanceBeforeDisplay} → ${r.kaderBalanceAfterDisplay}`,
        ),
      tx(r.explorerUrl, r.txHash),
      ...extra,
    ),
  );
}

export function errorBox(t: Translator, error: unknown, explorer?: string) {
  const e = error instanceof ApiError ? error : undefined;
  const name = e?.errorName ?? (error instanceof DOMException ? error.name : "");
  const messages: Record<string, string> = {
    NotAllowedError: t(
      "The card prompt closed or timed out. Keep the card nearby and try again. If this card or key was never enrolled here, enroll it first.",
      "Permintaan kartu ditutup atau waktunya habis. Siapkan kartu lalu coba lagi. Jika kartu atau kunci ini belum terdaftar di sini, daftarkan dahulu.",
    ),
    TestCardElsewhere: t(
      "This test card was made in another browser, and only that browser can tap it. Use your own test card.",
      "Kartu uji ini dibuat di peramban lain dan hanya bisa dipakai di sana. Gunakan kartu uji Anda sendiri.",
    ),
    InvalidStateError: t(
      "This key is already registered. Use its existing entry.",
      "Kunci ini sudah terdaftar. Gunakan data yang ada.",
    ),
    SecurityError: t(
      "Open the console on its configured secure origin.",
      "Buka konsol di alamat aman sesuai konfigurasi.",
    ),
    DailyLimit: t(
      "Already paid today. Select another patient or wait until 07:00 WIB (00:00 UTC).",
      "Sudah dibayar hari ini. Pilih pasien lain atau tunggu hingga 07.00 WIB (00.00 UTC).",
    ),
    NonceUsed: t(
      "Visit already recorded. Check Payouts before trying again.",
      "Kunjungan sudah tercatat. Periksa Pembayaran sebelum mencoba lagi.",
    ),
    BadBeacon: t("The day changed. Start the visit again.", "Hari berganti. Mulai ulang kunjungan."),
    AuthorizationFailed: t(
      "Use the registered caregiver’s card and try again.",
      "Gunakan kartu pendamping terdaftar dan coba lagi.",
    ),
    EnrollmentDeskRefused: t(
      "Ask the program administrator to check enrollment permissions.",
      "Minta pengelola program memeriksa izin pendaftaran.",
    ),
    PatientNotEnrolled: t(
      "Check the selected patient or enroll a card first.",
      "Periksa pasien yang dipilih atau daftarkan kartu dahulu.",
    ),
    NotSettleable: t(
      "Refresh the list and check the deadline. Ledger time can lag by a few seconds.",
      "Muat ulang daftar dan periksa batas waktu. Waktu jaringan bisa terlambat beberapa detik.",
    ),
    AuditWindowClosed: t(
      "The audit window closed. Refresh and settle this payout.",
      "Waktu audit berakhir. Muat ulang dan selesaikan pembayaran.",
    ),
    InsufficientFunds: t(
      "The program needs more available funds. Contact the administrator.",
      "Dana tersedia tidak cukup. Hubungi pengelola program.",
    ),
    TooManyRequests: t(
      "Too many requests from this address. Wait a few minutes, then try again.",
      "Terlalu banyak permintaan dari alamat ini. Tunggu beberapa menit lalu coba lagi.",
    ),
    DailyBudget: t(
      "This site has sent all its transactions for today. It opens again at 07:00 WIB (00:00 UTC).",
      "Batas transaksi situs ini untuk hari ini sudah tercapai. Dibuka lagi pukul 07.00 WIB (00.00 UTC).",
    ),
    BonusAlreadyPaid: t("The bonus was paid already. Refresh the list.", "Bonus telah dibayar. Muat ulang daftar."),
    NotEligible: t(
      "Record a paid visit before attesting an outcome.",
      "Catat kunjungan berbayar sebelum mengesahkan hasil.",
    ),
  };
  const detail =
    messages[name] ??
    (["PriceUnavailable", "StalePrice", "PriceOutOfBounds"].includes(name)
      ? t("Ask the operator to check the rupiah exchange rate.", "Minta operator memeriksa kurs rupiah.")
      : error instanceof TypeError || !navigator.onLine
        ? t(
            "Check your connection and that the server is running. Check existing records before submitting again.",
            "Periksa koneksi dan pastikan server berjalan. Periksa catatan sebelum mengirim ulang.",
          )
        : t(
            e?.message || "Check the card and connection, then review records before retrying.",
            "Periksa kartu dan koneksi. Tinjau catatan sebelum mencoba lagi.",
          ));
  return h(
    "div",
    { class: "alert", role: "alert" },
    glyph("info", 22),
    box(
      "",
      h("strong", {}, t("Couldn’t confirm this action", "Tindakan belum dapat dikonfirmasi")),
      h("p", {}, detail),
      name && h("small", {}, name, e?.code ? ` (#${e.code})` : ""),
      explorer && e?.txHash && tx(`${explorer}/tx/${e.txHash}`, e.txHash),
    ),
  );
}

export function loading(t: Translator, message = t("Loading records…", "Memuat catatan…")) {
  return h("div", { class: "waiting", role: "status" }, h("i", { "aria-hidden": "true" }), message);
}

// All buttons in a related action group lock together until the result is known.
export async function run(
  ctx: Context,
  buttons: HTMLButtonElement[],
  out: HTMLElement,
  message: string,
  task: () => Promise<void>,
) {
  if (buttons.some((b) => b.dataset.busy)) return;
  const enabled = buttons.filter((b) => !b.disabled);
  for (const b of enabled) {
    b.disabled = true;
    b.dataset.busy = "true";
  }
  out.replaceChildren(loading(ctx.t, message));
  // On a phone the message can be below the screen, and a transaction takes seconds.
  out.tabIndex = -1;
  out.scrollIntoView({ block: "nearest" });
  try {
    if (!navigator.onLine) throw new TypeError();
    await task();
  } catch (e) {
    if (!ctx.signal.aborted) out.replaceChildren(errorBox(ctx.t, e, ctx.cfg.explorer));
  } finally {
    for (const b of enabled) {
      b.disabled = false;
      delete b.dataset.busy;
    }
    if (out.isConnected && out.textContent) {
      out.focus({ preventScroll: true });
      out.scrollIntoView({ block: "nearest" });
    }
  }
}

export function confirmAction(ctx: Context, heading: string, detail: string, confirm: string, onConfirm: () => void) {
  const cancel = action("btn outline", ctx.t("Cancel", "Batal"));
  const ok = action("btn primary", confirm);
  const dialog = h(
    "dialog",
    { "aria-labelledby": "confirm-title", "aria-describedby": "confirm-detail" },
    h("h2", { id: "confirm-title" }, heading),
    h("p", { id: "confirm-detail" }, detail),
    box("actions", cancel, ok),
  );
  cancel.onclick = () => dialog.close();
  ok.onclick = () => {
    dialog.close();
    onConfirm();
  };
  // It leaves the page once its exit transition is over.
  dialog.onclose = () =>
    void Promise.allSettled(dialog.getAnimations().map((a) => a.finished)).then(() => dialog.remove());
  // One that is still closing makes way.
  ctx.host.querySelector("dialog")?.remove();
  ctx.host.append(dialog);
  dialog.showModal();
  cancel.focus();
}

export function searchField(t: Translator) {
  const placeholder = t("Find a patient", "Cari pasien");
  const input = h("input", { type: "search", "aria-label": placeholder, placeholder, autocomplete: "off" });
  return { input, field: h("label", { class: "search" }, glyph("search", 19), input) };
}

export function copyButton(t: Translator, value: string) {
  const copy = action("copy", glyph("copy", 17), t("Copy", "Salin"));
  copy.onclick = async () => {
    try {
      await navigator.clipboard.writeText(value);
      copy.replaceChildren(glyph("check", 17), t("Copied", "Disalin"));
    } catch {
      copy.textContent = t("Select the address to copy", "Pilih alamat untuk menyalin");
    }
  };
  return copy;
}
