import "./demo.css";
import { icon } from "./icons.ts";
import { brand, language, careCard, translate, type Lang, type Translator } from "./shared.ts";

// This presentation has no service adapter and never creates a credential.
let step = 0;
let returned = false;
let replayed = false;

function device(t: Translator, audit: boolean) {
  return `<div class="scene tap-scene">
    <div class="device" aria-hidden="true">
      <div class="speaker"></div>
      <img width="30" height="30" src="/mark.svg" alt=""/>
      <span>${audit ? t("Audit check", "Pemeriksaan") : t("New visit", "Kunjungan baru")}</span>
      <div class="reader">${icon("waves", 56)}</div>
      <b>${audit ? t("Tap again", "Tap lagi") : t("Ready to tap", "Siap membaca")}</b>
      <span>${t("Patient", "Pasien")} 024</span>
      <div class="device-rule"></div>
    </div>
    <button class="tap-card" type="button" data-do="tap"><span class="sr">${t("Tap the simulated card", "Tempelkan kartu simulasi")} · </span>${careCard(t)}</button>
    <span class="tap-hint">${icon("waves", 18)} ${t("Tap the card or drag it to the phone", "Ketuk kartu atau geser ke ponsel")}</span>
    <span class="tap-flash">${icon("check", 54)}</span>
  </div>`;
}

function ticket(t: Translator) {
  const checks = [
    t("Enrolled card signed", "Kartu terdaftar menandatangani"),
    t("Worker and date match", "Kader dan tanggal sesuai"),
    t("No earlier visit today", "Belum ada kunjungan hari ini"),
  ];
  const row = (label: string, value: string) => `<div class="stub-row"><span>${label}</span><b>${value}</b></div>`;
  const paid = t("Paid to kader", "Dibayar ke kader");
  const held = t("Held for review", "Ditahan untuk audit");
  const final = step === 4;
  const verification = step === 1;
  return `<div class="scene"><div class="stub">
    <div class="stub-head"><img src="/mark.svg" alt="" width="32" height="32"/><span>${t("Sample visit", "Contoh kunjungan")} · 024</span></div>
    ${
      verification
        ? `<div class="stub-check">${icon("verified", 46)}</div><h2>${t("Card verified", "Kartu terverifikasi")}</h2>
      ${checks.map((c) => `<div class="check-row">${icon("check")} ${c}</div>`).join("")}`
        : `
      <div class="stub-value">${final ? (returned ? "1.9042437" : "2.7203482") : "2.7203482"} <small>TUSD</small></div>
      <p>${final ? t("Total paid to the worker", "Total dibayar ke kader") : t("Test value of Rp 50.000", "Nilai uji Rp 50.000")}</p>
      <div class="allocation ${final && !returned ? "complete" : ""}"><span>70%</span><span>30%</span></div>
      ${row(paid, "1.9042437")}
      ${row(!final ? held : returned ? t("Back to program", "Kembali ke program") : t("Released to kader", "Dicairkan ke kader"), "0.8161045")}
      ${row(t("Program pool left", "Sisa dana program"), final && returned ? "8.0957563" : "7.2796518")}`
    }
    <div class="stub-foot">${verification ? "WEBAUTHN · 024" : t("TEST TOKENS", "TOKEN UJI")} <span>${t("SIMULATION", "SIMULASI")}</span></div>
   </div></div>`;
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
  document.title = t("Try a visit", "Simulasi kunjungan") + " | Proof of Care";
  let busy = false;
  function draw(focus = true) {
    const titles = [
      t("Make the first tap.", "Tempelkan kartu."),
      t("What did the tap prove?", "Apa bukti dari tap?"),
      t("The worker gets paid.", "Kader menerima bayaran."),
      t("One more tap.", "Tempelkan lagi."),
      returned
        ? t("The hold goes back.", "Dana kembali ke program.")
        : t("The full share is paid.", "Pembayaran lengkap."),
    ];

    const tap = step === 0 || step === 3;
    const prose = [
      t(
        "A community health worker (kader) starts a TB support visit for Patient 024. You’re the patient. Use the illustrated card to sign this visit on the worker’s phone.",
        "Kader memulai kunjungan pendampingan TBC untuk Pasien 024. Anda berperan sebagai pasien. Gunakan kartu di layar untuk menandatangani kunjungan ini di ponsel kader.",
      ),
      t(
        "The registered card signed today’s visit for this worker. The program can check that signature once. It still can’t tell who held the card or what care took place.",
        "Kartu terdaftar menandatangani kunjungan hari ini untuk kader ini. Program hanya menerima tanda tangan satu kali. Siapa pemegangnya dan layanan yang diberikan tetap perlu diperiksa.",
      ),
      t(
        "The visit draws from a shared donor pool of 10 test tokens. The kader gets 70% now. The remaining 30% is reserved. This sample visit was selected for review.",
        "Dana awal dari donatur sebesar 10 token uji. Kader menerima 70% tarif sekarang. Sisanya 30% ditahan. Contoh kunjungan ini terpilih untuk audit.",
      ),
      t(
        "An auditor needs to see the same card tapped again within two minutes. Try a second tap, or skip ahead to see what happens if the window closes.",
        "Auditor perlu menyaksikan kartu yang sama ditempelkan lagi dalam dua menit. Coba tap kedua atau lewati waktu untuk melihat akibatnya.",
      ),
      returned
        ? t(
            "The window closed without a second tap. After settlement the program recovers the held 30%. The worker keeps the first payment.",
            "Waktu habis tanpa tap kedua. Setelah penyelesaian, 30% yang ditahan kembali ke program. Kader tetap menerima pembayaran awal.",
          )
        : t(
            "The auditor witnessed a second tap. The program released the held 30% to the worker. A clinical outcome would still need a separate attestation.",
            "Auditor menyaksikan tap kedua. Program mencairkan 30% sisanya ke kader. Hasil pengobatan tetap memerlukan pengesahan terpisah.",
          ),
    ];
    const next = [
      t("Tap patient card", "Tempelkan kartu"),
      t("See the payment", "Lihat pembayaran"),
      t("Review the visit", "Tinjau kunjungan"),
      t("Tap for the auditor", "Tap untuk auditor"),
    ];
    root.innerHTML = `<div class="demo-shell">
      <header class="public-head"><div class="wrap top-row">${brand}
        <div class="head-actions">${language(lang)}<a class="btn outline small" href="#top">${t("Exit demo", "Keluar")} ${icon("close", 16)}</a></div>
      </div></header>
      <main class="demo" tabindex="-1">
        <div class="demo-top">
          <span class="sim-tag">${t("Local simulation", "Simulasi lokal")}</span>
          <button type="button" class="text-link" data-do="restart" ${step === 0 ? "hidden" : ""}>${icon("replay", 16)} ${t("Restart", "Ulangi")}</button>
        </div>
        <ol class="demo-steps">${steps.map((s, i) => `<li ${step === i ? 'aria-current="step"' : ""} class="${step >= i ? "reached" : ""}"><span>${i < step ? icon("check", 16) : i + 1}</span>${s}</li>`).join("")}</ol>
        <div class="demo-content">
          <div class="demo-copy">
            <h1 tabindex="-1">${titles[step]}</h1>
            <p>${prose[step]}</p>
            ${step === 0 ? `<div class="visit-price"><span>${t("Visit tariff", "Tarif kunjungan")}</span>Rp 50.000</div>` : ""}
            ${step === 2 ? `<p class="demo-small">${t("The test policy samples 50% of visits. The rest can be settled after two minutes without another tap.", "Kebijakan uji memilih 50% kunjungan. Sisanya dapat diselesaikan setelah dua menit tanpa tap kedua.")}</p>` : ""}
          </div>
          ${tap ? device(t, step === 3) : ticket(t)}
          <div class="demo-actions">
          ${
            step === 4
              ? `<a class="btn primary" href="#/app/visit">${t("Explore the sample app", "Buka aplikasi contoh")} ${icon("arrow")}</a>
            <a class="text-link" href="#records">${t("See recorded testnet runs", "Lihat catatan testnet")} ${icon("out", 16)}</a>`
              : `<button type="button" class="btn primary" data-do="${tap ? "tap" : "next"}">${tap ? icon("waves") : ""} ${next[step]} ${tap ? "" : icon("arrow")}</button>`
          }
          ${
            step === 1
              ? `<button class="text-link" type="button" data-do="replay" ${replayed ? "hidden" : ""}>${icon("replay", 17)} ${t("Try the same signature", "Coba tanda tangan yang sama")}</button>
            <p role="status" class="replay-note">${replayed ? t("Duplicate blocked (NonceUsed). A second payment was refused.", "Duplikat ditolak (NonceUsed). Pembayaran kedua diblokir.") : ""}</p>`
              : ""
          }
          ${step === 3 ? `<button type="button" class="text-link" data-do="expire">${icon("clock", 18)} ${t("Let the window expire", "Biarkan waktu habis")}</button>` : ""}
          </div>
        </div>
        <div class="demo-bottom">${step > 0 ? `<button type="button" class="text-link" data-do="prev">${icon("back", 17)} ${t("Back", "Kembali")}</button>` : ""}
          <span>${t("Illustrative data and simulated hardware. No transactions are sent.", "Data contoh dan simulasi perangkat. Tidak ada transaksi yang dikirim.")}</span></div>
      </main></div>`;
    if (tap) initCard(root, activateTap);
    if (focus) {
      root.querySelector("h1")!.focus({ preventScroll: true });
      window.scrollTo({ top: 0, behavior: "instant" });
    }
  }

  function activateTap() {
    if (busy) return;
    busy = true;
    const scene = root.querySelector(".tap-scene")!;
    scene.classList.add("tapped");
    root.querySelectorAll("button[data-do]").forEach((b) => b.setAttribute("disabled", ""));
    window.setTimeout(
      () => {
        if (signal.aborted) return;
        busy = false;
        step++;
        returned = false;
        draw();
      },
      matchMedia("(prefers-reduced-motion:reduce)").matches ? 0 : 720,
    );
  }

  root.addEventListener(
    "click",
    (e) => {
      if (!(e.target instanceof Element) || busy) return;
      const action = e.target.closest<HTMLElement>("[data-do]")?.dataset.do;
      if (action === "tap") return activateTap();
      if (action === "replay") {
        replayed = true;
        draw(false);
        root.querySelector<HTMLButtonElement>('[data-do="next"]')?.focus();
        return;
      }
      if (action === "restart") {
        step = 0;
        replayed = false;
      } else if (action === "prev") step--;
      else if (action === "next") step++;
      else if (action === "expire") {
        step = 4;
        returned = true;
      } else return;
      draw();
    },
    { signal },
  );
  signal.addEventListener(
    "abort",
    () => {
      if (location.hash !== "#/demo") {
        step = 0;
        returned = false;
        replayed = false;
      }
    },
    { once: true },
  );
  draw();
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
