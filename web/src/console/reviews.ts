import type { Grant, OutcomeRow, PayoutRow, TxResult } from "../api.ts";
import { short } from "../shared.ts";
import {
  a,
  action,
  box,
  confirmAction,
  copyButton,
  empty,
  errorBox,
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
import { readCard } from "./visits.ts";

// Keep the console's original grace period for ledger time after the deadline.
const LEDGER_LAG = 10;

function filterList(ctx: Context, labels: Record<string, string>, list: HTMLElement) {
  const { t } = ctx;
  const { input, field } = searchField(t);
  const filter = h(
    "select",
    { "aria-label": t("Filter by status", "Filter menurut status") },
    ...Object.entries(labels)
      .sort(([a], [b]) => (a === "all" ? -1 : b === "all" ? 1 : 0))
      .map(([value, label]) => h("option", { value }, label)),
  );
  const none = empty(t("No matches. Try a different filter.", "Tidak ada hasil. Coba filter lain."));
  const more = action("text-link", t("Show more", "Tampilkan lagi"));
  const count = h("span", { class: "row-count", "aria-live": "polite" });
  const controls = box("filters", field, filter, count);
  let limit = 20;
  const apply = () => {
    const term = input.value.toLowerCase().trim();
    let total = 0;
    for (const row of list.querySelectorAll<HTMLElement>(".payout")) {
      const includes =
        row.querySelector(".choice-label")!.textContent!.toLowerCase().includes(term) ||
        row.dataset.handle?.toLowerCase().includes(term);
      const match = filter.value === "all" || filter.value === row.dataset.status;
      row.hidden = !match || !includes || ++total > limit;
    }
    more.hidden = total <= limit;
    none.hidden = total > 0;
    count.textContent = `${Math.min(total, limit)} / ${list.children.length}`;
  };
  input.oninput = filter.onchange = () => {
    limit = 20;
    apply();
  };
  more.onclick = () => {
    limit += 20;
    apply();
  };
  apply();
  return box("panel queue", controls, list, none, more);
}

function reload(ctx: Context) {
  const button = action("btn outline small", glyph("replay", 16), ctx.t("Refresh", "Muat ulang"));
  button.onclick = ctx.refresh;
  return button;
}
function grantRecord(ctx: Context, g: Grant) {
  const { t, cfg } = ctx;
  const deposits = g.deposits.map((d) =>
    box(
      "deposit",
      d.from ? external(`${cfg.explorer}/account/${d.from}`, short(d.from)) : t("Deposit", "Setoran"),
      tx(`${cfg.explorer}/tx/${d.txHash}`, d.txHash),
    ),
  );
  return box(
    "grant",
    box("head-line", h("h3", {}, t("Grant ", "Hibah ") + g.id), h("strong", {}, g.totalDisplay)),
    box("head-line", hint(`${t("Deposits", "Setoran")} · ${deposits.length}`), copyButton(t, g.address)),
    h("code", { class: "grant-address" }, g.address),
    ...deposits,
  );
}

async function grants(ctx: Context, host: HTMLElement) {
  const { local, t, client } = ctx;
  try {
    const { grants } = await client.grants();
    host.replaceChildren(
      box(
        "head-line",
        h("h2", {}, t("Grant funding", "Dana hibah")),
        h(
          "span",
          { class: "tag" },
          local ? t("Recorded testnet · 21 Dec 2026", "Arsip testnet · 21 Des 2026") : "Stellar testnet",
        ),
      ),
      hint(
        t(
          "Deposits carry a grant ID. All grants fund one pool. A visit cannot be traced to one donor.",
          "Setoran memiliki ID hibah. Semua hibah masuk ke satu kumpulan dana. Kunjungan tidak bisa dikaitkan ke satu donatur.",
        ),
      ),
      local
        ? hint(
            t(
              "These are archived deposits, independent of the simulated payouts above.",
              "Setoran ini adalah arsip, terpisah dari simulasi pembayaran di atas.",
            ),
          )
        : hint(
            t(
              "Totals cover deposits found in the available event history.",
              "Total mencakup setoran dari riwayat peristiwa yang tersedia.",
            ),
          ),
      grants.length
        ? box("grant-grid", ...grants.map((g) => grantRecord(ctx, g)))
        : empty(t("No grants found.", "Belum ada hibah.")),
    );
  } catch (e) {
    const retry = action("text-link", t("Reload grant records", "Muat ulang data hibah"));
    retry.onclick = () => {
      host.replaceChildren(loading(t));
      void grants(ctx, host);
    };
    host.replaceChildren(errorBox(t, e), retry);
  }
}

function key(row: PayoutRow) {
  return row.status === "Open" ? (row.audit ? "audit" : "held") : row.status;
}

export async function payouts(ctx: Context) {
  const { host, t, cfg, client, ready, local } = ctx;
  const grantPanel = box("panel grants", loading(t));
  const items = h("ul", { class: "payment-rows" });
  const queue = box("stack", loading(t));
  host.replaceChildren(
    title(
      t("Program review · Auditor", "Tinjauan program · Auditor"),
      t("Payouts and audits", "Pembayaran dan audit"),
      reload(ctx),
    ),
    box("stack", queue, grantPanel),
  );
  void grants(ctx, grantPanel);
  const { now, payouts: rows } = await client.payouts();
  if (ctx.signal.aborted) return;
  if (!rows.length) {
    queue.replaceChildren(
      empty(
        t("No paid visits yet.", "Belum ada kunjungan berbayar."),
        a(ctx.link("visit"), "btn primary", t("New visit", "Kunjungan baru")),
      ),
    );
    return;
  }
  const labels: Record<string, string> = {
    all: t("All statuses", "Semua status"),
    audit: t("Audit pending", "Menunggu audit"),
    held: t("Held", "Ditahan"),
    Released: t("Released", "Dicairkan"),
    Failed: t("Returned to program", "Kembali ke program"),
    Unknown: t("Unknown", "Tidak diketahui"),
  };
  const overview = box("overview");
  function stats() {
    const groups = [
      { name: t("Open", "Terbuka"), status: "Open" },
      { name: labels.Released!, status: "Released" },
      { name: t("Returned", "Dikembalikan"), status: "Failed" },
      { name: labels.Unknown!, status: "Unknown" },
    ]
      .map((g) => ({ ...g, count: rows.filter((r) => r.status === g.status).length }))
      .filter((g) => g.status !== "Unknown" || g.count);
    const bar = box("distribution");
    const counts = box("counts");
    for (const group of groups) {
      const part = box(group.status);
      part.style.flex = String(group.count);
      bar.append(part);
      counts.append(h("span", {}, h("i", { class: group.status }), group.name, h("b", {}, String(group.count))));
    }
    overview.replaceChildren(
      box(
        "overview-main",
        box(
          "head-line",
          h("h2", {}, t("Recent visits", "Kunjungan terbaru")),
          hint(t("Up to 20 latest visits", "Maksimal 20 terbaru")),
        ),
        bar,
        counts,
      ),
      box(
        "overview-aside",
        glyph("clock", 25),
        h(
          "p",
          {},
          t(
            `The program pays ${cfg.upfrontPercent}% immediately and holds the rest for ${cfg.auditWindow} seconds. ${cfg.auditPercent}% of visits need a second tap for an auditor.`,
            `Program langsung membayar ${cfg.upfrontPercent}% dan menahan sisanya selama ${cfg.auditWindow} detik. ${cfg.auditPercent}% kunjungan perlu tap kedua di depan auditor.`,
          ),
          local
            ? t(" The simulation alternates audit selections.", " Simulasi memakai kedua alur secara bergantian.")
            : "",
        ),
      ),
    );
  }
  const skew = now - Date.now() / 1000;
  const ticks: Array<() => void> = [];
  function rowFor(p: PayoutRow) {
    const chip = h("span", { class: "chip" }, labels[key(p)]);
    const when = h("span", { class: "deadline" });
    const actions = box("payout-actions");
    const out = statusBox();
    const date = new Date(p.paidAt);
    const dateText = date.toLocaleString(t("en-GB", "id-ID"), {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
    const item = h(
      "li",
      { class: "payout", "data-status": key(p), "data-nonce": p.nonce },
      box(
        "row-id",
        h("strong", { class: "choice-label" }, labelFor(t, p.label)),
        h("span", {}, dateText),
        tx(`${cfg.explorer}/tx/${p.txHash}`, p.txHash),
      ),
      box("row-amount", h("strong", {}, p.upfrontDisplay), h("span", {}, t("Paid upfront", "Dibayar di awal"))),
      box("row-amount held", h("strong", {}, p.heldDisplay), h("span", {}, t("Review share", "Bagian audit"))),
      box("review-state", chip, when),
      actions,
      out,
    );
    if (p.status !== "Open") return item;
    const tap = action(
      "btn primary small",
      glyph("waves", 17),
      local
        ? t("Simulate audit tap", "Simulasi tap audit")
        : t("Patient taps for the auditor", "Pasien tap untuk auditor"),
    );
    tap.disabled = !ready;
    const fail = action("text-link danger", t("Fail audit", "Gagalkan audit"));
    const settle = action("btn outline small", t("Settle", "Selesaikan"));
    const buttons = [tap, fail, settle];
    const finish = (r: TxResult, status: "Released" | "Failed", message: string) => {
      p.status = status;
      item.dataset.status = status;
      chip.textContent = labels[status]!;
      actions.replaceChildren();
      when.remove();
      out.replaceChildren(success(ctx, message, r));
      stats();
    };
    settle.onclick = () =>
      void run(ctx, buttons, out, t("Settling…", "Menyelesaikan…"), async () => {
        const r = await client.settle(p.nonce);
        if (r.status === "Released")
          finish(r, r.status, t(`Released ${p.heldDisplay} to the kader`, `${p.heldDisplay} dicairkan ke kader`));
        else if (r.status === "Failed")
          finish(
            r,
            r.status,
            t(
              `Audit expired. ${p.heldDisplay} returned to the program.`,
              `Waktu habis. ${p.heldDisplay} kembali ke program.`,
            ),
          );
        else throw new Error("Unexpected payout status");
      });
    tap.onclick = () =>
      void run(
        ctx,
        buttons,
        out,
        local
          ? t("Simulating the second tap…", "Menyimulasikan tap kedua…")
          : t("Tap the same patient or caregiver card…", "Tempelkan kartu pasien atau pendamping yang sama…"),
        async () => {
          const challenge = await client.auditChallenge(p.nonce);
          if (ctx.signal.aborted) return;
          const assertion = await readCard(ctx, challenge);
          if (ctx.signal.aborted) return;
          out.replaceChildren(loading(t));
          const r = await client.passAudit({ nonce: p.nonce, ...assertion });
          finish(
            r,
            "Released",
            t(`Audit passed: released ${r.amountDisplay}`, `Audit lolos. ${r.amountDisplay} dicairkan.`),
          );
        },
      );
    fail.onclick = () =>
      confirmAction(
        ctx,
        t("Fail this audit?", "Gagalkan audit ini?"),
        t(
          `${p.label} · ${p.heldDisplay} will return to the program. This decision is final.`,
          `${labelFor(t, p.label)} · ${p.heldDisplay} akan kembali ke program. Keputusan ini bersifat final.`,
        ),
        t("Confirm failure", "Konfirmasi gagal"),
        () =>
          void run(ctx, buttons, out, t("Returning the hold…", "Mengembalikan dana…"), async () => {
            const r = await client.failAudit(p.nonce);
            finish(
              r,
              "Failed",
              t(
                `Audit failed. ${p.heldDisplay} returned to the program.`,
                `Audit gagal. ${p.heldDisplay} kembali ke program.`,
              ),
            );
          }),
      );
    if (p.audit) actions.append(tap, fail);
    actions.append(settle);
    ticks.push(() => {
      if (p.status !== "Open" || buttons.some((b) => b.dataset.busy)) return;
      const seconds = p.due - (Date.now() / 1000 + skew);
      const left = Math.ceil(seconds);
      const open = seconds >= 0;
      const wait = Math.ceil(seconds + LEDGER_LAG);
      tap.hidden = fail.hidden = !open;
      settle.hidden = p.audit && open;
      settle.disabled = p.audit ? seconds + LEDGER_LAG >= 0 : wait > 0;
      when.textContent =
        p.audit && open
          ? t(`Tap by ${time(p.due)} · ${left}s`, `Tap sebelum ${time(p.due)} · ${left} dtk`)
          : p.audit
            ? t("Expired · Settle to return funds", "Berakhir · Selesaikan untuk mengembalikan dana")
            : settle.disabled
              ? t(`Release in ${wait}s`, `Cair dalam ${wait} dtk`)
              : t("Ready to release", "Siap dicairkan");
    });
    return item;
  }
  stats();
  items.append(...rows.map(rowFor));
  queue.replaceChildren(overview, filterList(ctx, labels, items));
  const update = () => ticks.forEach((tick) => tick());
  update();
  const timer = window.setInterval(update, 1000);
  ctx.signal.addEventListener("abort", () => window.clearInterval(timer), { once: true });
}

export async function outcomes(ctx: Context) {
  const { host, t, cfg, client } = ctx;
  const rows = await client.outcomes();
  const labels = {
    all: t("All patients", "Semua pasien"),
    0: t("No paid visits", "Belum dibayar"),
    ready: t("Eligible", "Memenuhi syarat"),
    1: t("Cured", "Sembuh"),
    2: t("Treatment completed", "Pengobatan lengkap"),
  };
  const list = h("ul", { class: "outcome-rows" });
  function item(p: OutcomeRow) {
    const status = String(p.outcome ?? (p.visits ? "ready" : 0));
    const chip = h("span", { class: "chip" }, labels[status as keyof typeof labels]);
    const actions = box("payout-actions");
    const out = statusBox();
    const row = h(
      "li",
      { class: "payout", "data-status": status, "data-handle": p.handle },
      box("row-id", h("strong", { class: "choice-label" }, labelFor(t, p.label)), h("span", {}, short(p.handle))),
      box("row-amount", h("strong", {}, String(p.visits)), h("span", {}, t("Paid visits", "Kunjungan dibayar"))),
      box("review-state", chip),
      actions,
      out,
    );
    if (!p.outcome && p.visits) {
      const buttons = ([1, 2] as const).map((code) => {
        const label = labels[code];
        const button = action("btn outline small", label);
        button.onclick = () =>
          confirmAction(
            ctx,
            t("Attest this outcome?", "Sahkan hasil ini?"),
            t(
              `${p.label} · ${label}. This issues a one-time ${cfg.bonusDisplay} equivalent bonus to the kader. Confirm only as the clinician.`,
              `${labelFor(t, p.label)} · ${label}. Ini memberikan bonus satu kali setara ${cfg.bonusDisplay} kepada kader. Hanya tenaga medis yang boleh mengonfirmasi.`,
            ),
            t("Confirm outcome", "Sahkan hasil"),
            () =>
              void run(ctx, buttons, out, t("Recording outcome…", "Mencatat hasil…"), async () => {
                const r = await client.attest(p.handle, code);
                row.dataset.status = String(code);
                chip.textContent = label;
                actions.replaceChildren();
                out.replaceChildren(
                  success(ctx, t(`Bonus paid: ${r.amountDisplay}`, `Bonus dibayar sebesar ${r.amountDisplay}`), r),
                );
              }),
          );
        return button;
      });
      actions.append(...buttons);
    }
    return row;
  }
  list.append(...rows.reverse().map(item));
  host.replaceChildren(
    title(
      t("Clinical review · Clinician", "Tinjauan klinis · Tenaga medis"),
      t("Treatment outcomes", "Hasil pengobatan"),
      reload(ctx),
    ),
    box(
      "stack",
      box(
        "callout",
        glyph("outcomes", 28),
        box(
          "",
          h("h2", {}, cfg.bonusDisplay + " · " + t("One-time bonus", "Bonus satu kali")),
          hint(
            t(
              "A clinician records the outcome separately. After a paid visit, an attestation pays the kader a test bonus. A tap alone cannot establish recovery.",
              "Tenaga medis mencatat hasil secara terpisah. Setelah kunjungan berbayar, pengesahan memberi kader bonus uji. Tap saja tidak membuktikan kesembuhan.",
            ),
          ),
        ),
      ),
      rows.length
        ? filterList(ctx, labels, list)
        : empty(
            t("No enrolled patients.", "Belum ada pasien terdaftar."),
            a(ctx.link("enroll"), "btn primary", t("Enroll a card", "Daftarkan kartu")),
          ),
    ),
  );
}
