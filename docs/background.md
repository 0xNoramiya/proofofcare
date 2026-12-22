# Why test a card at a home visit?

[Documentation](README.md) · [What runs on testnet](evidence.md) · [Trust assumptions](security-notes.md)

## Starting point

In conversations with the project author, a TB program holder, community health workers (*kader*) and staff at a primary health center (*puskesmas*) described collecting a signature and a photo for each visit. Workers received a flat monthly amount. Participants thought a tap might add useful evidence, though the process was still unclear to them.

The field notes identify participants by role and contain no patient data. These conversations informed the design. Demand for per-visit pay and the effectiveness of a tap remain open questions. The organizations cited below are sources of background information. No partnership or pilot is implied.

The design asks whether a patient could sign a specific worker's visit before the worker leaves. A grant holder could check the payment without waiting for someone to reconcile a paper claim. The [testnet implementation](architecture.md) demonstrates the payment path. A field study would still have to ask who controls the card and how people feel about using it.

## Evidence behind the design

**Which report counts?** In a [Zimbabwe study of performance-based financing](https://pubmed.ncbi.nlm.nih.gov/40857295/), verifiers interviewed 55% of sampled patients. Of those interviewed, 17% gave responses inconsistent with the record. In a [Ugandan 99DOTS study](https://journals.plos.org/digitalhealth/article?id=10.1371%2Fjournal.pdig.0000138), median recorded adherence was 58.4% using patient calls alone and 99.4% when staff confirmations were included. Both illustrate why the source of a report matters. Neither measures fraud in Indonesian TB programs.

**Why Indonesia?** WHO estimated [1.09 million incident TB cases in Indonesia in 2023](https://www.who.int/indonesia/news/detail/08-01-2026-indonesia-charts-next-phase-of-tb-response-through-national-programme-review) and [10% of global incidence in 2024](https://www.who.int/teams/global-programme-on-tuberculosis-and-lung-health/tb-reports/global-tuberculosis-report-2025/tb-disease-burden/1-1-tb-incidence). [InfoPublik](https://infopublik.id/index.php/kategori/nasional-sosial-budaya/996335/kemenkes-dorong-percepatan-transformasi-posyandu-berbasis-siklus-hidup) reported roughly 1.5 million health workers across 303,000 community health posts. Those figures cover the broader network, including services outside TB.

**Why Rp 50,000?** [Reporting on a TB outreach scheme](https://health.detik.com/berita-detikhealth/d-8193805/perjuangan-jatminah-kader-tbc-disisihkan-negara-tapi-dirangkul-asing) describes a Rp 50,000 reward for specific activities. The demo borrows that amount as an illustrative tariff. Payment arrangements vary, including the monthly payments described above.

**Why grant accounting?** [Global Voices](https://globalvoices.org/2025/10/31/tight-budgets-and-bureaucracy-hamper-efforts-to-fight-tuberculosis-in-indonesia/) reported that Global Fund grants accounted for 64% of Indonesian TB program funding in 2023. [Penabulu](https://penabulufoundation.org/en/community-pr-for-tb-elimination-in-indonesia-2024-2026/) describes a US$32.829 million community grant for 2024 to 2026. [Health Policy Watch](https://healthpolicy-watch.news/global-fund-shortfall/) reported US$12.64 billion against a US$18 billion target at the eighth replenishment. These figures explain the interest in traceable funding. The prototype distinguishes deposits and pools the proceeds.

## Choosing a credential

A contactless card can work without a patient phone, a battery or a typed code. A [Token2 card](https://www.token2.com/products/t2f2-nfc-card-pin-release3-4) was listed at US$16.06, or US$13.81 each for 100 or more, before tax and shipping on 22 December 2026. Procurement, replacement and local availability remain open questions.

A [FIDO developer discussion](https://groups.google.com/a/fidoalliance.org/g/fido-dev/c/kiBDb6uvqgI) reported Android NFC limitations for user verification and discoverable credentials. The [browser options](../web/src/card.ts) discourage both for compatibility. The [physical tests](evidence.md#physical-usb-key) used USB on Windows and Android. NFC has been tested only with a virtual authenticator.

Related work includes Simprints for biometric identification, M-TIBA for health wallets, 99DOTS for adherence reporting and [Stellar Aid Assist](https://stellar.org/aidassist) for disbursements. Here the worker receives payment when the program verifies a signature from a patient or caregiver credential.

## Before a field pilot

These are proposals. The repository does not implement them.

- Test physical NFC and evaluate both card and USB workflows with users. Assess consent, lost cards, accessibility and the burden of a second tap.
- Separate staff signing roles, revoke lost cards and departed staff, rotate patient handles per treatment episode and define a donor-controlled return of unspent funds.
- Evaluate a minimum payment, longer audit windows, a lower sampling rate and stricter outcome evidence, including patient confirmation. The demo settings deliberately make review possible in minutes.
- Assess a licensed partner for rupiah payouts with qualified local advisers. A proposed model would keep donor USDC in escrow and pay workers in rupiah. See [Bank Indonesia's statement on rupiah payments](https://www.bi.go.id/id/publikasi/ruang-media/news-release/pages/sp_232521.aspx) and [reporting on the OJK position](https://wartaekonomi.co.id/read585866/ojk-tegaskan-kripto-tak-bisa-jadi-alat-pembayaran-di-indonesia).
- Design an evaluation with a program holder before making claims about payment speed, care quality or treatment outcomes.
