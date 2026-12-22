import "./console.css";
import { api, type AppConfig } from "../api.ts";
import { webauthnAvailable } from "../card.ts";
import { brand, language, short, translate, type Lang } from "../shared.ts";
import {
  h,
  a,
  action,
  art,
  box,
  errorBox,
  external,
  facts,
  glyph,
  hint,
  labelFor,
  loading,
  title,
  type Child,
  type Context,
} from "./ui.ts";
import { visit, result, enroll, unseen, VISIT_ENDED } from "./visits.ts";
import { payouts, outcomes } from "./reviews.ts";

let testnetConfig: AppConfig | undefined;

export async function renderConsole(root: HTMLElement, lang: Lang, path: string, signal: AbortSignal) {
  const t = translate(lang);
  const pages = {
    visit: [t("Visit", "Kunjungan"), "visit", visit],
    enroll: [t("Enroll", "Daftar"), "card", enroll],
    payouts: [t("Payouts", "Pembayaran"), "payouts", payouts],
    outcomes: [t("Outcomes", "Hasil"), "outcomes", outcomes],
    program: [t("Program", "Program"), "program", program],
    result: [t("Visit receipt", "Bukti kunjungan"), "verified", result],
  } as const;
  const tabs = ["visit", "enroll", "payouts", "outcomes", "program"] as const;
  const page = path === "result" ? "result" : (tabs.find((p) => p === path) ?? "visit");
  const mode = "Stellar testnet";
  const ready = webauthnAvailable();
  document.title = `${pages[page][0]} · ${mode} | Proof of Care`;
  const main = h("main", { class: "desk-main", id: "desk", tabindex: "-1" });
  const modeBadge = h("span", { class: "sim-tag test-tag" }, mode);
  const nav = h(
    "nav",
    { class: "desk-nav", "aria-label": t("Workspace", "Ruang kerja") },
    ...tabs.map((k) => {
      const [label, icon] = pages[k];
      return h(
        "a",
        { href: `#/${k}`, "aria-current": k === (page === "result" ? "visit" : page) ? "page" : false },
        glyph(icon),
        label,
      );
    }),
  );
  const net = h("div", { class: "connectivity", role: "status" });
  const top = h(
    "header",
    { class: "desk-top" },
    box("desk-bar", art(brand), nav, box("desk-tools", modeBadge, art(language(lang)))),
  );
  const skip = a("#desk", "skip", t("Skip to content", "Ke konten utama"));
  skip.onclick = (e) => {
    e.preventDefault();
    main.focus();
  };
  const foot = h(
    "footer",
    { class: "desk-foot" },
    h("span", {}, t("Stellar testnet console", "Konsol Stellar testnet")),
    a("#/demo", "text-link", t("Guided demo", "Panduan demo"), glyph("arrow", 16)),
  );
  const content = box("desk-content");
  const refresh = () => {
    if (!signal.aborted) window.dispatchEvent(new Event("hashchange"));
  };
  const updateNet = () => {
    net.replaceChildren();
    if (!navigator.onLine)
      net.append(
        glyph("offline"),
        t("Offline. ", "Luring. "),
        t("Reconnect before submitting. Nothing is queued.", "Hubungkan kembali sebelum mengirim. Tidak ada antrean."),
        action("text-link", t("Retry", "Coba lagi")),
      );
  };
  net.onclick = refresh;
  updateNet();
  for (const event of ["offline", "online"]) window.addEventListener(event, updateNet, { signal });
  // A payment that ended after its page was left: show it here instead.
  const notice = h("div", { class: "visit-notice", "aria-live": "polite" });
  const updateNotice = () => {
    const ended = page === "result" ? undefined : unseen;
    notice.replaceChildren();
    if (!ended) return;
    if ("error" in ended) {
      notice.append(errorBox(t, ended.error, testnetConfig?.explorer));
      return;
    }
    notice.append(
      box(
        "success",
        glyph("verified", 23),
        box(
          "",
          h("strong", {}, `${t("Paid ", "Dibayar ")}${ended.paid.upfrontDisplay} · ${labelFor(t, ended.paid.patientLabel)}`),
          a("#/result", "text-link", t("View receipt", "Lihat bukti"), glyph("arrow", 16)),
        ),
      ),
    );
  };
  updateNotice();
  window.addEventListener(VISIT_ENDED, updateNotice, { signal });
  const cardUnavailable = !ready && ["visit", "payouts", "enroll"].includes(page);
  main.append(net, notice);
  if (cardUnavailable)
    main.append(
      box(
        "alert",
        glyph("info"),
        t(
          "Card access is unavailable. Open this console in Chrome on localhost or HTTPS.",
          "Kartu belum dapat diakses. Buka konsol di Chrome melalui localhost atau HTTPS.",
        ),
      ),
    );
  main.append(content);
  root.replaceChildren(box("desk", skip, top, main, foot));
  main.focus({ preventScroll: true });
  content.append(loading(t));
  try {
    // A paid receipt is already complete. Do not hide it behind another
    // network request while the audit clock is running.
    // Between pages nothing in it changes but the rate, which only Program shows.
    const cfg = (page !== "program" && testnetConfig) || (await api.config());
    if (signal.aborted) return;
    testnetConfig = cfg;
    const ctx: Context = { t, cfg, ready, refresh, signal, host: content };
    await pages[page][2](ctx);
  } catch (err) {
    if (signal.aborted) return;
    const retry = action("btn primary", glyph("replay", 17), t("Try again", "Coba lagi"));
    retry.onclick = refresh;
    content.replaceChildren(
      box(
        "panel load-error",
        h("h1", {}, t("Records unavailable", "Catatan tak tersedia")),
        errorBox(t, err),
        box("actions", retry),
      ),
    );
  }
}

function program(ctx: Context) {
  const { cfg, t, host } = ctx;
  const account = (id: string, kind = "account") => external(`${cfg.explorer}/${kind}/${id}`, short(id, 7));
  const policy = box(
    "panel",
    h("h2", {}, t("Payment policy", "Aturan pembayaran")),
    facts([
      [t("Visit tariff", "Tarif kunjungan"), cfg.tariffDisplay],
      [t("Test value", "Nilai uji"), cfg.quoteDisplay],
      [t("Paid upfront", "Dibayar di awal"), cfg.upfrontPercent + "%"],
      [t("Audit probability", "Peluang audit"), cfg.auditPercent + "%"],
      [t("Review window", "Waktu audit"), cfg.auditWindow + " s"],
      [t("Outcome bonus", "Bonus hasil"), cfg.bonusDisplay],
      [t("Program ends", "Program berakhir"), new Date(cfg.endsAt * 1000).toLocaleDateString()],
      [
        t("Rate as of", "Kurs per"),
        cfg.priceTimestamp
          ? new Date(cfg.priceTimestamp * 1000).toLocaleString()
          : t("Not available", "Tidak tersedia"),
      ],
    ]),
    hint(
      t(
        "The tariff is set in rupiah and paid in TUSD, a test token.",
        "Tarif ditetapkan dalam rupiah dan dibayar dengan TUSD, token uji.",
      ),
    ),
    hint(
      t(
        "After the end date the donor can withdraw funds that are not held for a visit.",
        "Setelah tanggal berakhir, donatur dapat menarik dana yang tidak ditahan untuk kunjungan.",
      ),
    ),
  );
  const detail = box(
    "panel",
    h("h2", {}, t("Testnet connections", "Koneksi testnet")),
    facts(accountRows(cfg, t, account)),
    hint(
      `${t("Enrollment desk rule", "Aturan pendaftaran")} ${cfg.adminAccount.deskRule} · ${cfg.adminAccount.deskFunctions.join(", ")} · ${t("until ledger", "hingga ledger")} ${cfg.adminAccount.deskValidUntilLedger}`,
    ),
    a("#records", "text-link", t("Recorded testnet transactions", "Riwayat transaksi testnet"), glyph("out", 16)),
  );
  const access = box(
    "panel",
    h("h2", {}, t("Console access", "Akses konsol")),
    hint(
      t(
        "This prototype combines the staff roles in one console without a login. Its server signs for the enrollment desk, operator, auditor and clinician. In a real program each role holds its own key.",
        "Prototipe ini menggabungkan peran petugas dalam satu konsol tanpa login. Server menandatangani atas nama meja pendaftaran, operator, auditor, dan tenaga medis. Dalam program nyata, setiap peran memegang kuncinya sendiri.",
      ),
    ),
  );
  host.replaceChildren(
    title(t("Administration", "Administrasi"), t("Program details", "Detail program")),
    box("two-panels", box("stack", policy, access), detail),
  );
}

function accountRows(cfg: AppConfig, t: Context["t"], link: (id: string, kind?: string) => Child) {
  const rows: [string, Child][] = [
    [t("Program contract", "Kontrak program"), link(cfg.contractId, "contract")],
    [t("Program admin", "Admin program"), link(cfg.adminAccount.contractId, "contract")],
    [t("Rupiah oracle", "Oracle rupiah"), link(cfg.oracleId, "contract")],
    [cfg.tokenCode, link(cfg.tokenId, "contract")],
    ["Kader", link(cfg.kader)],
    ["Auditor", link(cfg.auditor)],
    [t("Clinician", "Tenaga medis"), link(cfg.clinician)],
    [t("Donor", "Donatur"), link(cfg.donor)],
    ["RP ID", cfg.rpId],
  ];
  if (cfg.feeSponsor) rows.push([cfg.feeSponsor.name, link(cfg.feeSponsor.account)]);
  return rows;
}
