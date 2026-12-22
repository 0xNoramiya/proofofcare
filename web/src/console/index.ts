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
  confirmAction,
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
import { createSample } from "./sample.ts";
import { visit, result, enroll, clearVisit, unseen, VISIT_ENDED } from "./visits.ts";
import { payouts, outcomes } from "./reviews.ts";

let sample = createSample();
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
  // Only the explicit, existing console URLs can ever use the server.
  const local = path !== "result" && !tabs.some((tab) => tab === path);
  const name = local ? path.split("/")[1] : path;
  const page = name === "result" ? "result" : (tabs.find((p) => p === name) ?? "visit");
  const link = (p: string) => (local ? `#/app/${p}` : `#/${p}`);
  const mode = local ? t("Sample data", "Data contoh") : "Stellar testnet";
  const client = local ? sample : api;
  const ready = local || webauthnAvailable();
  document.title = `${pages[page][0]} · ${mode} | Proof of Care`;
  const main = h("main", { class: "desk-main", id: "desk", tabindex: "-1" });
  const modeBadge = h("span", { class: local ? "sim-tag" : "sim-tag test-tag" }, mode);
  const nav = h(
    "nav",
    { class: "desk-nav", "aria-label": t("Workspace", "Ruang kerja") },
    ...tabs.map((k) => {
      const [label, icon] = pages[k];
      return h(
        "a",
        { href: link(k), "aria-current": k === (page === "result" ? "visit" : page) ? "page" : false },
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
    h(
      "span",
      {},
      local
        ? t(
            "Local simulation · Reload to reset",
            "Simulasi lokal · Muat ulang untuk mengatur ulang",
          )
        : t("Stellar testnet console", "Konsol Stellar testnet"),
    ),
    box(
      "foot-links",
      local && a("#/demo", "text-link", t("Guided demo", "Panduan demo"), glyph("arrow", 16)),
      a(
        local ? "#/enroll" : "#/app/visit",
        "text-link",
        local ? t("Live app", "Aplikasi langsung") : t("Open sample app", "Buka contoh"),
        glyph("arrow", 16),
      ),
    ),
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
        local
          ? t("The sample still works.", "Simulasi tetap bisa digunakan.")
          : t(
              "Reconnect before submitting. Nothing is queued.",
              "Hubungkan kembali sebelum mengirim. Tidak ada antrean.",
            ),
      );
    if (!navigator.onLine && !local) net.append(action("text-link", t("Retry", "Coba lagi")));
  };
  net.onclick = () => {
    if (!local) refresh();
  };
  updateNet();
  for (const event of ["offline", "online"]) window.addEventListener(event, updateNet, { signal });
  // A payment that ended after its page was left: show it here instead.
  const notice = h("div", { class: "visit-notice", "aria-live": "polite" });
  const updateNotice = () => {
    const ended = page === "result" ? undefined : unseen.get(local);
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
          a(link("result"), "text-link", t("View receipt", "Lihat bukti"), glyph("arrow", 16)),
        ),
      ),
    );
  };
  updateNotice();
  window.addEventListener(VISIT_ENDED, updateNotice, { signal });
  const cardUnavailable = !ready && ["visit", "payouts", "enroll"].includes(page);
  if (local)
    main.append(
      box(
        "sample-note",
        glyph("info", 19),
        h(
          "span",
          {},
          t("Sample app: taps are simulated and no key is read.", "Aplikasi contoh: tap disimulasikan dan kunci tidak dibaca."),
        ),
        a("#/enroll", "text-link", t("Use a real USB key or card", "Pakai kunci USB atau kartu asli"), glyph("arrow", 16)),
      ),
    );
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
    const cfg = (!local && page === "result" && testnetConfig) || (await client.config());
    if (signal.aborted) return;
    if (!local) testnetConfig = cfg;
    const ctx: Context = { t, local, cfg, client, link, ready, refresh, signal, host: content };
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
        box(
          "actions",
          retry,
          !local && a("#/app/" + page, "text-link", t("Open sample data", "Buka data contoh"), glyph("arrow", 17)),
        ),
      ),
    );
  }
}

function program(ctx: Context) {
  const { cfg, t, local, link, host } = ctx;
  const account = (id: string, kind = "account") => external(`${cfg.explorer}/${kind}/${id}`, short(id, 7));
  const reset = action("btn outline", glyph("replay", 17), t("Reset sample data", "Atur ulang data contoh"));
  reset.onclick = () =>
    confirmAction(
      ctx,
      t("Reset this session?", "Atur ulang sesi?"),
      t(
        "This clears your sample visits, enrollments and reviews.",
        "Kunjungan, kartu, dan audit contoh Anda akan dihapus.",
      ),
      t("Reset", "Atur ulang"),
      () => {
        sample = createSample();
        clearVisit(true);
        location.hash = link("visit");
      },
    );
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
      [
        t("Rate as of", "Kurs per"),
        cfg.priceTimestamp
          ? new Date(cfg.priceTimestamp * 1000).toLocaleString()
          : local
            ? t("21 Dec 2026", "21 Des 2026")
            : t("Not available", "Tidak tersedia"),
      ],
    ]),
    hint(
      t(
        "The tariff is set in rupiah and paid in TUSD, a test token.",
        "Tarif ditetapkan dalam rupiah dan dibayar dengan TUSD, token uji.",
      ),
    ),
  );
  const detail = box(
    "panel",
    h(
      "h2",
      {},
      local
        ? t("Recorded testnet setup", "Konfigurasi testnet tercatat")
        : t("Testnet connections", "Koneksi testnet"),
    ),
    local &&
      hint(
        t(
          "Archived on 21 Dec 2026. Addresses below and grant receipts refer to that run. Sample activity stays on this page.",
          "Arsip 21 Des 2026. Alamat dan bukti hibah berasal dari pengujian itu. Aktivitas contoh hanya di halaman ini.",
        ),
      ),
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
    box(
      "actions",
      local && reset,
      a(
        local ? "#/enroll" : "#/app/visit",
        "text-link",
        local
          ? t("Open testnet console", "Buka konsol testnet")
          : t("Return to samples", "Kembali ke contoh"),
        glyph("arrow", 16),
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
    ["RP ID", cfg.rpId],
  ];
  if (cfg.feeSponsor) rows.push([cfg.feeSponsor.name, link(cfg.feeSponsor.account)]);
  return rows;
}
