import { icon } from "./icons.ts";
import { brand, language, careCard, translate, short, repository, type Lang, type Translator } from "./shared.ts";
import { receipts } from "./records.ts";

function evidence(t: Translator) {
  const groups: [string, [keyof typeof receipts, string, string][]][] = [
    [
      t("Physical USB key", "Kunci USB fisik"),
      [
        ["usb", t("Visit signed on desktop", "Kunjungan di desktop"), "1.9042437 TUSD"],
        ["usbReplay", t("Same signature retried", "Tanda tangan dikirim ulang"), "NonceUsed (#3)"],
        ["usbAudit", t("Second tap for auditor", "Tap kedua saat audit"), t("Released", "Dicairkan")],
        ["usbPhone", t("Visit signed on an Android phone", "Kunjungan di ponsel Android"), "1.9042437 TUSD"],
      ],
    ],
    [
      t("Software card", "Simulasi kartu"),
      [
        ["visit", t("Paid at the tap", "Dibayar saat kartu ditempelkan"), "1.8990775 TUSD"],
        ["replay", t("Duplicate refused", "Duplikat ditolak"), "NonceUsed (#3)"],
        ["caregiver", t("Caregiver visit", "Kunjungan dengan pendamping"), t("Paid", "Dibayar")],
        ["pass", t("Second tap for auditor", "Tap kedua saat audit"), t("Released", "Dicairkan")],
        ["expire", t("Missed second tap", "Tanpa tap kedua"), t("Returned", "Dikembalikan")],
        ["settle", t("No audit requested", "Tanpa audit"), t("Released", "Dicairkan")],
        ["bonus", t("Outcome bonus", "Bonus hasil pengobatan"), "5.4259359 TUSD"],
        ["batch", t("Private batch of 3 taps", "3 tap dalam mode privat"), "8.1610446 TUSD"],
      ],
    ],
    [
      t("Grant deposits", "Setoran hibah"),
      [
        ["grant1", t("Grant 1", "Hibah 1"), "6 TUSD"],
        ["grant2", t("Grant 2", "Hibah 2"), "4 TUSD"],
      ],
    ],
  ];
  return groups
    .map(
      ([label, records], idx) => `
    <details name="records" ${idx === 0 ? "open" : ""}>
      <summary>${label} <span>${idx === 1 ? t("21 and 22", "21 dan 22") : "22"} ${t("Dec", "Des")} 2026</span>${icon("expand")}</summary>
      ${records
        .map(
          ([
            key,
            description,
            value,
          ]) => `<a class="receipt" href="https://stellar.expert/explorer/testnet/tx/${receipts[key]}" target="_blank" rel="noopener noreferrer">
        <span>${description}</span><b>${value}</b><code>${short(receipts[key], 6)} ${icon("out", 16)}</code>
      </a>`,
        )
        .join("")}
    </details>`,
    )
    .join("");
}

function questions(t: Translator) {
  const entries = [
    [
      t("What does a tap actually prove?", "Apa yang dibuktikan oleh tap kartu?"),
      t(
        "The enrolled card or security key signed a specific visit. The tap alone cannot tell us who was holding it, whether a visit happened, how well someone was treated, whether they took their medication or what the outcome was.",
        "Kartu atau kunci keamanan terdaftar telah menandatangani catatan kunjungan tertentu. Tap saja tidak membuktikan siapa yang memegang kartu, apakah kunjungan terjadi, kualitas layanan, kepatuhan minum obat, atau hasil pengobatan.",
      ),
    ],
    [
      t("Does the patient need a phone or a wallet?", "Apakah pasien perlu ponsel atau dompet digital?"),
      t(
        "The health worker needs a connected device. The patient brings a card or USB key. A registered caregiver can tap for someone who needs help. That permission covers only visits and audits for this program.",
        "Kader memerlukan perangkat yang terhubung internet. Pasien cukup membawa kartu atau kunci USB. Pendamping terdaftar dapat mewakili pasien, khusus untuk kunjungan dan audit dalam program ini.",
      ),
    ],
    [
      t("Can a donor trace a grant?", "Bisakah donatur melacak dana hibah?"),
      t(
        "Each grant has a deposit address and public transfer records. All deposits share one pool, so a specific payment cannot be attributed to an individual donor. After the program’s end date, the donor account set at deployment can withdraw unspent funds.",
        "Setiap hibah memiliki alamat setoran dan riwayat transfer publik. Dana digabungkan sehingga pembayaran tertentu tidak dapat dikaitkan dengan satu donatur. Setelah program berakhir, akun donatur yang ditetapkan sejak awal dapat menarik sisa dana.",
      ),
    ],
    [
      t("What can the public see?", "Apa yang dapat dilihat publik?"),
      t(
        "The standard flow uses a random patient code. Names stay off the ledger, but visits, workers, times and outcomes can be linked. A separate testnet experiment pays a batch without publishing patient codes. It omits audits and outcome bonuses.",
        "Alur standar menggunakan kode pasien acak. Nama tidak masuk ke buku besar, tetapi kunjungan, kader, waktu, dan hasil dapat dikaitkan. Eksperimen terpisah di testnet membayar beberapa kunjungan tanpa menerbitkan kode pasien, tanpa audit dan bonus hasil.",
      ),
    ],
    [
      t("Why Stellar?", "Mengapa Stellar?"),
      t(
        "A Stellar smart contract checks the card’s WebAuthn signature, converts the rupiah tariff using an operator-posted rate and pays the registered worker in one transaction. A relayer covers the network fee. A visit can only be paid once per patient per UTC day.",
        "Kontrak pintar Stellar memeriksa tanda tangan WebAuthn, mengonversi tarif rupiah menggunakan kurs dari operator, dan membayar kader dalam satu transaksi. Relayer menanggung biaya jaringan. Pembayaran dibatasi satu kunjungan per pasien per hari UTC.",
      ),
    ],
    [
      t("Is this ready for a field program?", "Apakah ini sudah siap digunakan di lapangan?"),
      t(
        "This is a prototype on Stellar testnet, paying in a test token called TUSD. A USB key has signed visits on a desktop and on an Android phone. A physical NFC card, role separation, a licensed rupiah payout partner and a field pilot are still ahead.",
        "Ini masih prototipe di Stellar testnet dengan token uji bernama TUSD. Kunci USB sudah diuji di desktop dan ponsel Android. Uji kartu NFC fisik, pemisahan peran, mitra penyaluran rupiah berizin, serta uji lapangan masih diperlukan.",
      ),
    ],
  ];
  return entries.map(([q, a]) => `<details><summary>${q}${icon("plus")}</summary><p>${a}</p></details>`).join("");
}

export function landing(lang: Lang) {
  const t = translate(lang);
  const how = t("How it works", "Cara kerja");
  const notes = t("Field notes", "Catatan lapangan");
  const records = t("Testnet records", "Catatan testnet");
  const demo = t("Try the demo", "Coba demo");
  const faq = t("FAQ", "Tanya jawab");
  const open = t("Open app", "Buka aplikasi");
  const actions = `<a href="#/demo" class="btn primary">${icon("play", 17)} ${demo}</a>`;
  const chapters = [
    [
      t("The worker starts a visit", "Kader memulai kunjungan"),
      t(
        "The community health worker, or kader, selects the patient’s code on a phone. The program prepares a request for this visit, this worker and today’s date.",
        "Kader memilih kode pasien di ponsel. Program menyiapkan permintaan khusus untuk kunjungan, kader, dan tanggal hari ini.",
      ),
    ],
    [
      t("The patient taps a card", "Pasien menempelkan kartu"),
      t(
        "The card signs the request. The program checks the signature and refuses repeats. The card’s presence is verifiable. Who held it and what care took place remain human questions.",
        "Kartu menandatangani permintaan. Program memeriksa tanda tangan dan menolak duplikat. Tap membuktikan keberadaan kartu. Pemegang kartu dan layanan yang diberikan tetap perlu dikonfirmasi oleh manusia.",
      ),
    ],
    [
      t("The program pays the worker", "Program membayar kader"),
      t(
        "Of a Rp 50.000 visit tariff, 70% is paid straight away. The program holds 30% for review. On testnet, both are paid in TUSD, a test token.",
        "Dari tarif Rp 50.000, 70% langsung dibayarkan dan 30% ditahan untuk ditinjau. Di testnet, keduanya dibayar dengan TUSD, token uji.",
      ),
    ],
    [
      t("An auditor can ask for a second tap", "Auditor bisa meminta tap kedua"),
      t(
        "Half of test visits are randomly selected. A second tap in front of the auditor releases the rest. A missed check returns it to the program. Other visits can be settled after two minutes.",
        "Separuh kunjungan uji dipilih secara acak. Tap kedua di depan auditor mencairkan sisanya. Jika terlewat, dana kembali ke program. Kunjungan lain bisa diselesaikan setelah dua menit.",
      ),
    ],
  ];
  return `<a class="skip" href="#main">${t("Skip to content", "Ke konten utama")}</a>
  <header class="public-head" id="top">
   <div class="wrap top-row">
    ${brand}
    <nav id="menu" aria-label="${t("Main", "Utama")}">
      <a href="#how">${how}</a><a href="#field">${notes}</a><a href="#records">${records}</a><a href="#faq">${faq}</a>
    </nav>
    <div class="head-actions">${language(lang)}<a class="btn primary small" href="#/enroll">${open} ${icon("out", 17)}</a>
      <button type="button" class="menu-toggle" aria-label="Menu" aria-controls="menu" aria-expanded="false">${icon("menu", 26)}${icon("close", 26)}</button>
    </div>
   </div>
  </header>
  <main id="main" tabindex="-1">
    <section class="hero">
      <picture><source media="(max-width: 900px)" srcset="/art/visit-sm.webp" />
        <img src="/art/visit.webp" fetchpriority="high" width="1817" height="866" alt="${t("Illustration of a patient tapping a card on a community health worker’s phone in Indonesia.", "Ilustrasi pasien menempelkan kartu pada ponsel kader di Indonesia.")}"/>
      </picture>
      <div class="wrap">
        <div class="hero-copy">
          <p class="eyebrow">${t("Community health payments", "Pembayaran kader kesehatan")}</p>
          <h1>${t("A visit made.", "Kader datang.")}<br/><em>${t("A worker paid.", "Kader dibayar.")}</em></h1>
          <p class="lead">${t("A patient taps a card on a community health worker’s phone. That tap can release payment from a donor-funded program.", "Pasien menempelkan kartu pada ponsel kader. Dengan satu tap, program dapat membayar kader dari dana donatur.")}</p>
          <div class="hero-actions">${actions}<a href="#how" class="text-link">${how} ${icon("down", 18)}</a></div>
        </div>
      </div>
    </section>
    <div class="ribbon">
     <div class="wrap">
      <span>${icon("card", 31)} ${t("No patient phone needed", "Pasien cukup membawa kartu")}</span>
      <span>${icon("shield", 30)} ${t("Verifiable visit records", "Catatan yang dapat diperiksa")}</span>
      <a href="#records">${icon("stellar", 31)} ${t("Built on Stellar testnet", "Dibangun di Stellar testnet")} ${icon("out", 15)}</a>
     </div>
    </div>
    <section class="section wrap pair" id="how">
      <div class="how-copy">
        <p class="eyebrow">${how}</p>
        <h2>${t("From tap to payment.", "Dari tap ke pembayaran.")}</h2>
        <ol>${chapters.map(([title, description], i) => `<li><span class="index">0${i + 1}</span><div><h3>${title}</h3><p>${description}</p></div></li>`).join("")}</ol>
      </div>
      <div class="card-print">
        <a href="#/demo" class="card-face"><span class="sr">${demo} · </span>${careCard(t)}</a>
        <div class="print-cta">${actions}<p>${t("Real testnet transactions · No card or key needed", "Transaksi nyata di testnet · Tanpa kartu atau kunci")}</p>
          <a href="#/enroll" class="text-link">${t("Have a security key? Use it in the app", "Punya kunci keamanan? Pakai di aplikasi")} ${icon("arrow", 18)}</a></div>
      </div>
    </section>
    <section id="field">
      <div class="wrap pair section">
        <img src="/art/arrival.webp" loading="lazy" alt="${t("Illustration of a kader arriving for a home visit", "Ilustrasi kader tiba di rumah pasien")}" width="1080" height="864"/>
        <div>
          <p class="eyebrow">${notes} &nbsp; / &nbsp; Indonesia</p>
          <h2>${t("The work behind <em>one visit.</em>", "Di balik <em>satu kunjungan.</em>")}</h2>
          <p>${t("In conversations with the project team, local TB workers described a familiar routine. Visit a patient. Collect a signature. Take a photo. At the end of the month, receive a flat payment.", "Dalam percakapan dengan tim proyek, kader TBC menceritakan rutinitas mereka. Mengunjungi pasien. Meminta tanda tangan. Mengambil foto. Di akhir bulan, menerima bayaran tetap.")}</p>
          <p>${t("Proof of Care began with a question from primary care. Could a patient give the program a record it can check, and could the worker get paid before they walk back out the gate?", "Proof of Care berawal dari pertanyaan di layanan primer. Bisakah pasien memberikan bukti yang bisa diperiksa, lalu kader dibayar sebelum melangkah keluar pagar?")}</p>
          <a class="text-link" href="${repository}#field-notes" target="_blank" rel="noopener">${t("Read the field notes", "Baca catatan lapangan")} ${icon("out", 18)}</a>
        </div>
      </div>
    </section>
    <section id="records">
     <div class="wrap section pair">
       <div>
         <p class="eyebrow">${records}</p>
         <h2>${t("Check the receipts.", "Periksa transaksinya.")}</h2>
         <p>${t("These are recorded Stellar testnet transactions from separate runs. A physical USB key was tested on a desktop and on an Android phone. NFC has only been tested with a virtual card.", "Ini adalah transaksi Stellar testnet dari beberapa pengujian. Kunci USB fisik diuji di desktop dan ponsel Android. NFC baru diuji dengan kartu virtual.")}</p>
         <a class="text-link" href="${repository}#deployment-on-testnet" target="_blank" rel="noopener">${t("View technical details", "Lihat detail teknis")} ${icon("out", 18)}</a>
       </div>
       <div class="record-book">${evidence(t)}<p>${t("Links open Stellar Expert. Testnet resets can remove older records.", "Tautan membuka Stellar Expert. Data lama dapat terhapus saat testnet diatur ulang.")}</p></div>
     </div>
    </section>
    <section class="section wrap pair" id="faq">
      <div><p class="eyebrow">${faq}</p><h2>${t("Common questions.", "Tanya jawab.")}</h2>
      <a href="${repository}/blob/main/docs/security-notes.md" class="text-link" target="_blank" rel="noopener">${t("Read the security self-review", "Baca tinjauan keamanan internal")} ${icon("out", 18)}</a></div>
      <div>${questions(t)}</div>
    </section>
  </main>
  <footer class="site-foot"><div class="wrap">
    ${brand}
    <a class="text-link" href="#/demo">${demo} ${icon("arrow", 18)}</a>
    <a class="text-link" href="#/enroll">${open} ${icon("arrow", 18)}</a>
    <a class="text-link" href="${repository}" target="_blank" rel="noopener">GitHub ${icon("out", 18)}</a>
    <a class="text-link" href="#top">${t("Back to top", "Ke atas")} ${icon("up", 18)}</a>
  </div></footer>`;
}
