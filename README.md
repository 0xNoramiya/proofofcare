# Proof of Care

**No tap, no pay.** A community health worker (kader) is paid from a donor-funded Stellar contract only when the patient taps their own FIDO2 NFC card, or touches a USB security key, and its WebAuthn signature is verified on-chain. The tariff is set in rupiah and converted at an on-chain price. Part of each payment waits for a randomly drawn audit, and a clinician-attested treatment outcome pays a bonus.

## The problem, and who it is for

Results-based health programs pay for reported activity, and reports are hard to check.

- In Zimbabwe's performance-based financing program, verifiers reached only 55% of sampled patients, and in 17% of interviews the patient's account did not match the facility record ([PMC12380330](https://www.ncbi.nlm.nih.gov/pmc/articles/PMC12380330/)).
- Indonesia has about 1.09 million TB cases a year ([WHO Indonesia](https://www.who.int/indonesia/news/detail/08-01-2026-indonesia-charts-next-phase-of-tb-response-through-national-programme-review)) and accounted for 10% of global TB incidence in 2024 ([WHO Global TB Report 2025](https://www.who.int/teams/global-programme-on-tuberculosis-and-lung-health/tb-reports/global-tuberculosis-report-2025/tb-disease-burden/1-1-tb-incidence)).
- Global Fund grants were 64% of Indonesia's 2023 TB program funding ([Global Voices](https://globalvoices.org/2025/10/31/tight-budgets-and-bureaucracy-hamper-efforts-to-fight-tuberculosis-in-indonesia/)). The Penabulu-STPI community consortium holds a $32.8M Global Fund grant for 2024 to 2026 ([Penabulu Foundation](https://penabulufoundation.org/en/?p=13971)). The Global Fund's 8th replenishment raised $12.64B against an $18B target ([Health Policy Watch](https://healthpolicy-watch.news/global-fund-shortfall/)).
- TB kader rewards are claimed through activity reports, at Rp 50,000 per activity under the contact-investigation scheme ([detikHealth](https://health.detik.com/berita-detikhealth/d-8193805/perjuangan-jatminah-kader-tbc-disisihkan-negara-tapi-dirangkul-asing)). Indonesia has about 1.5 million health kader across 303,000 posyandu ([InfoPublik](https://infopublik.id/index.php/kategori/nasional-sosial-budaya/996335/kemenkes-dorong-percepatan-transformasi-posyandu-berbasis-siklus-hidup)).
- In a 99DOTS cohort, self-reported calls covered 58.4% of doses, while adding health-worker confirmations raised recorded adherence to 99.4% ([PMC10313004](https://pmc.ncbi.nlm.nih.gov/articles/PMC10313004)).

**Who it is for:** grant holders and donors who pay kader per visit and want each payment tied to evidence the patient produced, and kader who want to be paid on time without a paper claim.

**Why a card tap:** FIDO2 NFC cards cost about EUR 10 ([Token2](https://token2.com/shop/product/token2-t2f2-nfc-card-pin-fido2-1-u2f-security-card-with-pin-complexity-feature)) and need no phone, battery or literacy from the patient. A FIDO developer report says Android supports neither user verification nor discoverable credentials over NFC ([fido-dev](https://groups.google.com/a/fidoalliance.org/g/fido-dev/c/kiBDb6uvqgI)), so the design is tap-only: the card proves presence, not identity. USB security keys such as a YubiKey use the same code path. The contract never sees the transport, only the signed bytes.

## How it works

```mermaid
sequenceDiagram
    autonumber
    participant O as Operator
    participant K as Kader phone (web app)
    participant C as Patient FIDO2 card
    participant S as Console + relayer (Node)
    participant P as care_program (Soroban)
    participant F as fx_oracle (SEP-40)
    participant T as TUSD (Stellar Asset Contract)
    O->>P: post_beacon(random 32 bytes), once per UTC day
    K->>S: POST /api/visit/challenge {patient}
    S->>P: simulate challenge(visit with today's beacon)
    P-->>S: sha256(contract address || Visit(today, visit))
    K->>C: navigator.credentials.get over NFC or USB (tap or touch)
    C-->>K: authenticatorData, clientDataJSON, DER signature
    K->>S: POST /api/visit/submit
    S->>P: record_visit(...), relayer pays the fee
    P->>P: kader, patient, nonce, beacon, daily limit, RP ID, tap flag, challenge, counter, secp256r1_verify
    P->>F: lastprice(IDR)
    P->>T: transfer 70% of the tariff to visit.kader, hold 30%
    P-->>S: visit_paid event (with the hidden audit draw)
    Note over P: After the audit window: pass_audit (patient taps again for an auditor), or settle by anyone
```

1. **Setup.** A test dollar asset (TUSD) and its Stellar Asset Contract are deployed. `fx_oracle`, a SEP-40 price feed, gets the ECB USD/IDR reference rate, posted by an operator key. `care_program` is deployed with an admin, the operator, the token, the oracle, `sha256(RP_ID)` and a policy, then funded with 1000 TUSD. Two kaders, an auditor and a clinician are registered. A card's P-256 public key is stored against a random 32-byte patient handle.
2. **Daily beacon.** Once per UTC day the operator posts a random 32-byte beacon. A visit must carry today's beacon, so a card cannot sign visits ahead of the day.
3. **Visit.** The server builds `Visit {patient, kader, service, nonce, beacon}` and gets the challenge by simulating `challenge(visit)`. The challenge covers the contract address, the UTC day and the visit. The patient taps the card.
4. **Submit.** A relayer account submits `record_visit`. The function has no `require_auth`: the card signature is the only authority, and the payee is inside what the card signed.
5. **Pay.** The contract checks, in order: kader registered, patient enrolled, nonce unused, today's beacon, no paid visit for this patient today, RP ID hash, user-present flag, `clientDataJSON` type and challenge, signature counter, then the secp256r1 signature over `authData || sha256(clientDataJSON)`. It converts the Rp 50.000 tariff to TUSD at the oracle's price, refusing a price older than 7 days or one that would pay above the cap. It pays 70% to `visit.kader` at once and holds 30%.
6. **Audit lottery.** Every visit is drawn for audit with the configured probability. The draw is hidden from callers and costs the same either way, so it cannot be retried away. A drawn visit's held share is released only if a registered auditor submits a second tap of the same card during the audit window. Otherwise it returns to the program. Anyone can settle an undrawn visit after the window.
7. **Outcome bonus.** A registered clinician attests that the patient was cured or completed treatment. The kader who made the visits gets a one-time Rp 100.000 bonus, converted the same way.
8. **Proof.** The UI shows each transaction hash and the kader's balance before and after. Replaying a signed visit fails with `NonceUsed`, in simulation and on-chain.

Testnet policy: Rp 50.000 per visit, 70% at once, 50% of visits audited, a 120-second audit window, a Rp 100.000 bonus after one paid visit, caps of 5 TUSD per visit and 10 TUSD per bonus. The window and audit rate are short and high so one demo run shows every path within minutes. A real program would hold for days, audit a small share of visits and require a full course of treatment for the bonus.

| | |
|---|---|
| ![Visit](docs/screenshots/visit.png) | ![Paid, with the held share and the audit draw](docs/screenshots/paid.png) |
| ![A visit drawn for audit](docs/screenshots/audit.png) | ![Audit passed after a second tap](docs/screenshots/payouts.png) |
| ![Replay rejected](docs/screenshots/replay.png) | ![Outcome bonus](docs/screenshots/outcome.png) |

Screenshots from `make e2e`: the real web app on a Pixel 7 viewport, with Chrome's virtual authenticator as an NFC card, against the canonical deployment below. Kader balances include earlier test payments on the same deployment.

## What is real, simulated, or designed

| Part | Status |
|------|--------|
| `care_program` contract on Stellar testnet, with WebAuthn verification on-chain (secp256r1 host function) | **Real** |
| Payment to the kader, replay rejection, kader-swap rejection | **Real**, on testnet, hashes below |
| Daily beacon, one paid visit per patient per day, split payout, audit lottery, possession check by a second tap, settlement, outcome bonus | **Real**, on testnet, hashes below |
| Rupiah tariff | **Real contract, self-operated feed.** `fx_oracle` is a SEP-40 contract on testnet. The operator posts the European Central Bank's USD/IDR reference rate, fetched from `api.frankfurter.dev`. No rupiah moves: the rate only sets how much TUSD a visit pays |
| Reading a third-party oracle | **Real.** `make demo` also deploys `care_program` against Reflector's public SEP-40 FX feed on testnet and checks a EUR quote. That feed has no IDR |
| TUSD | **Simulated dollar.** A classic asset issued by a throwaway testnet account, used through its Stellar Asset Contract. Not USDC |
| Auditor and clinician | **Real contract roles, simulated people.** Each is a registered testnet account, but one local console holds every role's key (security notes F-11) |
| Patient card in `make demo` | **Simulated.** A software P-256 authenticator in Node that emits the same bytes as a U2F key over NFC |
| Patient card in `make e2e` | **Simulated.** Chrome's virtual authenticator driving the real web UI twice: U2F over NFC on a phone viewport, then CTAP2 over USB on a desktop viewport |
| NFC card on a real phone | **Not tested on hardware.** No NFC card was available. NFC is covered only by Chrome's virtual NFC authenticator in `make e2e` |
| USB security key (YubiKey) in a desktop browser | **Real, on the first contract version.** A YubiKey over USB, in Chrome on Windows, enrolled and signed a visit that paid the kader on testnet, and the replay failed on-chain. That run predates the beacon, audits and rupiah tariff. A run on the current contract is pending |
| YubiKey over USB-C on an Android phone | **Planned.** Checklist in [docs/hardware-run.md](docs/hardware-run.md) |
| Console and relayer server | **Real code**, local development server without login (binds to 127.0.0.1) |
| Patients | **Fictional** labels ("Patient A") and random handles |
| Everything in "Designed, not built" | **Designed only.** No code in this repo |

## How to run

### Prerequisites

- Node.js 22.12 or newer
- Rust via [rustup](https://rustup.rs). `rust-toolchain.toml` pins Rust 1.98.1 with the `wasm32v1-none` target, so the contracts build to the same bytes as the deployed ones. Install it with `rustup toolchain install` in the repo
- Stellar CLI 30.0.1 or newer ([install](https://developers.stellar.org/docs/tools/cli/install-cli))
- `make` (on Windows use the npm scripts: `npm ci`, then `npm run <target>`)
- Internet access to Stellar testnet, friendbot and `api.frankfurter.dev` (or set `USD_IDR_RATE`)

```bash
make check      # verifies versions and that testnet is reachable on protocol 30
```

### One command

```bash
make demo
```

This installs dependencies, generates fresh keys, funds them with friendbot, deploys TUSD, `fx_oracle` and a fresh `care_program`, and registers the roles. It then runs 21 checks against testnet with a software card:

- the rupiah quote, and a deliberately wrong rate refused by the cap;
- the kader swap, the paid visit and its held share, and the replay;
- the beacon and the daily limit;
- the audit lottery, a passed audit, an expired audit and a settlement after the window;
- the outcome bonus and its limits;
- the Reflector quote.

It prints transaction hashes and explorer links, writes `deployments/testnet.json` (public values) and `.env` (secrets, gitignored), and exits non-zero if any check fails. It takes about 5 minutes, 2 of them waiting for an audit window. Every run deploys new contracts, so it keeps working after testnet resets. Expected output is in [AGENTS.md](AGENTS.md#expected-output-of-make-demo).

### Tests (no network)

```bash
make test       # 48 care_program and 2 fx_oracle tests, TypeScript typecheck, 21 vitest tests
make lint       # cargo fmt --check, clippy -D warnings
```

### Dev mode with a security key

```bash
make setup      # fresh deployment for the web app
make dev        # builds web/, serves console + relayer on http://localhost:8787
```

Plug a USB security key into the same computer, open `http://localhost:8787` in Chrome or Edge, enroll the key, then record a visit. The Payouts tab runs audits and settlements, and the Outcomes tab attests outcomes. On an Android phone with the key in its USB-C port, forward the port over wireless debugging first (`adb reverse tcp:8787 tcp:8787`). Full checklists: [docs/hardware-run.md](docs/hardware-run.md). Check without hardware: keep `make dev` running and run `make e2e`.

## Deployment on testnet

Canonical run of `make demo` on 2026-12-21 (UTC), followed by `make e2e` on the same deployment. All hashes were re-checked with the RPC `getTransaction` method. The values are also in [deployments/testnet.json](deployments/testnet.json) until a new `make setup` or `make demo` overwrites that file. Testnet resets may remove these entries. Rerun `make demo` to reproduce.

| Item | Value |
|------|-------|
| `care_program` contract | [`CDWT7Q2WOE6BD4GYSYVQ7FVX44764RA57JW5Q3TPWUWH7PIQDZFZX73K`](https://stellar.expert/explorer/testnet/contract/CDWT7Q2WOE6BD4GYSYVQ7FVX44764RA57JW5Q3TPWUWH7PIQDZFZX73K) |
| `care_program` Wasm hash | `b4cc806378ad77a0f33a77ae35192057085b1295cbbafe68ee3477fb0218b741` |
| `fx_oracle` contract | [`CAB5S7WRZTH75H7OVQHAQUJRNBYCCC4XT67WONIOKXMIHNQFKSX5RRP3`](https://stellar.expert/explorer/testnet/contract/CAB5S7WRZTH75H7OVQHAQUJRNBYCCC4XT67WONIOKXMIHNQFKSX5RRP3) |
| `fx_oracle` Wasm hash | `137bdb43e77701a2b1cbde1a1590a7c1844b24f0a08ff79b759077d447bb99b6` |
| TUSD Stellar Asset Contract | [`CBMSJGBKWOUEOWOQGVMXEOIV4LSFNOAUABUTORMFXEWOXWALIMKOVOJL`](https://stellar.expert/explorer/testnet/contract/CBMSJGBKWOUEOWOQGVMXEOIV4LSFNOAUABUTORMFXEWOXWALIMKOVOJL) |
| Kader | [`GCEGOCB5EY6RA3J7K4O52CRQ6OADOKYFZXUYYJ4HDTICWDOZNSUEEQAH`](https://stellar.expert/explorer/testnet/account/GCEGOCB5EY6RA3J7K4O52CRQ6OADOKYFZXUYYJ4HDTICWDOZNSUEEQAH) |
| Auditor | [`GDEARITBM37663KW74TAWJ2BBGSQBMY6G6EPIQFET6RHCFGXP5OCHIU6`](https://stellar.expert/explorer/testnet/account/GDEARITBM37663KW74TAWJ2BBGSQBMY6G6EPIQFET6RHCFGXP5OCHIU6) |
| Clinician | [`GAVQWR6D3AE6W245XENDD2NE2OZOOZAEYPZXA7ORZKIPHDGOTR7NXN2Z`](https://stellar.expert/explorer/testnet/account/GAVQWR6D3AE6W245XENDD2NE2OZOOZAEYPZXA7ORZKIPHDGOTR7NXN2Z) |
| Deploy `fx_oracle` | [`76ea4469…6bccd887`](https://stellar.expert/explorer/testnet/tx/76ea44694748db16b5dd84dd148f9f559515017a575dfbbbc2dace456bccd887) |
| Post USD/IDR rate (1 USD = 18380 IDR, ECB, 2026-12-21) | [`05654de9…0b0f57fe`](https://stellar.expert/explorer/testnet/tx/05654de9a55f72bda8e56d50e762b0469e0a345631786a81b0ab53f10b0f57fe) |
| Deploy `care_program` | [`d9ed3a5a…56f1bc16`](https://stellar.expert/explorer/testnet/tx/d9ed3a5a1985d6ad56484d867c2ab3c07e6917a0fbd1af70798dc2da56f1bc16) |
| Fund program (mint 1000 TUSD) | [`554c2314…6d9dc3ff`](https://stellar.expert/explorer/testnet/tx/554c231451356d93b3ca650d90b86c4652252c7d99b2e609e24296c66d9dc3ff) |
| Register kader, auditor, clinician | [`d19e81fb…2a45c101`](https://stellar.expert/explorer/testnet/tx/d19e81fbf2b96bd792afd519e8a64322b8b62273f233dd0146d5a6272a45c101), [`71f26291…d78eada0`](https://stellar.expert/explorer/testnet/tx/71f26291b4b7b2fdcfdc15bfad4d4e1281891048b94fa2e37f54f390d78eada0), [`6625ce13…ad620620`](https://stellar.expert/explorer/testnet/tx/6625ce13d25c887ec6ca11db2f5d69f780c1cb28915d9a574ed48d3fad620620) |
| Post today's beacon | [`4c123a59…451ee33b`](https://stellar.expert/explorer/testnet/tx/4c123a595767138aa6123f99e884cdfbfade4bca9c71dd276d38a5cf451ee33b) |
| Enroll software card | [`e168bb8e…72a40d25`](https://stellar.expert/explorer/testnet/tx/e168bb8e3570e1d02b3979e14543bdd90160a7ae4b4b390ed544b4ea72a40d25) |
| **Paid visit** (Rp 50.000 = 2.7203482 TUSD: 1.9042437 paid, 0.8161045 held) | [`e4761a2d…dd391033`](https://stellar.expert/explorer/testnet/tx/e4761a2db930ae2d9cf6b52f219b2ee7d883592c6249dd5b2005bc02dd391033) |
| **Replay, rejected on-chain** (`NonceUsed`, failed tx) | [`151597dd…61a23585`](https://stellar.expert/explorer/testnet/tx/151597dd0dd04df25aa3331fd82adbe54cf15bbed0502eeeb74d5e5a61a23585) |
| Wrong rate posted (1 USD = 5000 IDR), quote refused with `PriceOutOfBounds`, rate restored | [`c77c1777…7a59c2f1`](https://stellar.expert/explorer/testnet/tx/c77c17779e7a23036f7c299745442e749af5d578176a11b67a7723757a59c2f1), [`0527c274…b5f38c1e`](https://stellar.expert/explorer/testnet/tx/0527c2743b6e3c2f69323979614783d8d7ed8b4fe5f3792ac75f5a56b5f38c1e) |
| Audit lottery: further visits, one per patient, 2 of 4 drawn in total | [`3188eb8b…67dd5610`](https://stellar.expert/explorer/testnet/tx/3188eb8b786dfff9254823b4d67755686829a54aea8f50c3c53a8f7067dd5610) (drawn), [`9a77c867…904c4e25`](https://stellar.expert/explorer/testnet/tx/9a77c86750ced11a9c8d55d545c9b22a204c16815ef739db3ede875e904c4e25) (not drawn), [`1846682e…04b4108e`](https://stellar.expert/explorer/testnet/tx/1846682eb8c698249e9fbba7dd6341c93397434ecc0a38f7e3ea076c04b4108e) (drawn) |
| **Audit passed** (second tap, held share released) | [`298e6bb9…f006dc09`](https://stellar.expert/explorer/testnet/tx/298e6bb99bc0accbae060854a63f8fd3a09c2a41f15d164395c12dc0f006dc09) |
| Audit nobody passed, settled after the window (held share returned to the program) | [`ae680038…6686c8ba`](https://stellar.expert/explorer/testnet/tx/ae680038bede3928e13f37d68d6d2a890729bd32115400a01dcd580a6686c8ba) |
| Undrawn visit settled after the window (held share released by the relayer) | [`fdb322f1…a0d0ddca`](https://stellar.expert/explorer/testnet/tx/fdb322f1c46db421e07793ddd9a2eebf1695b339e2481596a8424b3ba0d0ddca) |
| **Outcome bonus** (Rp 100.000 = 5.4406964 TUSD) | [`728ca89f…10906b30`](https://stellar.expert/explorer/testnet/tx/728ca89f0bbf599636415183e0cc2b9a2ed99cbf150ecb79b8a5221410906b30) |
| Same contract on Reflector's FX feed (3 EUR = 3.2112364 TUSD) | [`CBXADZJFZXEIVCP73ZHLUAPHHROFKOWBCMXS3LTJSSEJVRCPESGXSXPH`](https://stellar.expert/explorer/testnet/contract/CBXADZJFZXEIVCP73ZHLUAPHHROFKOWBCMXS3LTJSSEJVRCPESGXSXPH) |
| Web app, virtual NFC card: enroll, paid visit, replay rejected | [`6286abf9…9544ec8a`](https://stellar.expert/explorer/testnet/tx/6286abf9752cb4af44468184b43187ecb2700944f5de70685a5aff589544ec8a), [`e2828fd6…796da507`](https://stellar.expert/explorer/testnet/tx/e2828fd6cd9ec4607cfef30c00549fa41f288fd179037dfe43b5bc38796da507), [`14064ff7…dadcbd89`](https://stellar.expert/explorer/testnet/tx/14064ff7b4779f11b9943079ff09bfa71741af673c4cd4774d411e78dadcbd89) |
| Web app, virtual NFC card: visit not drawn, held share settled after the window | [`5da5b796…22557152`](https://stellar.expert/explorer/testnet/tx/5da5b7964b4b7a73bc5de91c6865f00b5dfce72ce11cb6eb1942460822557152) |
| Web app, virtual NFC card: outcome bonus | [`d58f31ec…fb7c2c4e`](https://stellar.expert/explorer/testnet/tx/d58f31eca543476ac88f7fc69f77cc91473fb830ac3a6e4e1aeb73b2fb7c2c4e) |
| Web app, virtual USB key: enroll, paid visit, replay rejected | [`e93c23d6…f6d51881`](https://stellar.expert/explorer/testnet/tx/e93c23d6dae8ef435e90f228959552120cbf294d7c46cf0ea48593baf6d51881), [`5dcb2d25…f9e7ca22`](https://stellar.expert/explorer/testnet/tx/5dcb2d258c3a70c76fc18c85986ec2d82eaa01522c0a5a6d5a6cff04f9e7ca22), [`f300a66b…dd5e93b0`](https://stellar.expert/explorer/testnet/tx/f300a66b38572461efb61f912a99d5cb572642481e52aefc64106f7bdd5e93b0) |
| Web app, virtual USB key: visit drawn, audit passed after a second tap | [`574c7478…c2613f8e`](https://stellar.expert/explorer/testnet/tx/574c7478a88f35ebfe0bce6df0093fa96faf3fe03fb319d547e247f5c2613f8e) |
| Web app, virtual USB key: outcome bonus | [`92a0f70c…c4d98819`](https://stellar.expert/explorer/testnet/tx/92a0f70cf3a6c606ac88a9d2e9f5d7d9ba1e827378f4de312c32cb6ac4d98819) |
| Web app, virtual NFC card, screenshot run: paid visit, audit passed, outcome bonus | [`0f4c6f50…3739157c`](https://stellar.expert/explorer/testnet/tx/0f4c6f5004bf7d966eb0b812a5571a51fd3972c96164ae41f8c690703739157c), [`98b827cc…04cd02b5`](https://stellar.expert/explorer/testnet/tx/98b827cc38905cb762565615e585d496cbba71204b6035b1d2834daf04cd02b5), [`a02bd684…5f5e7e1e`](https://stellar.expert/explorer/testnet/tx/a02bd6846a213d3183910dba406303d7373d6fdbf690a83ce1884bdf5f5e7e1e) |

Network fees charged on this deployment, paid by the relayer or the role that signs:

| Call | Fee (stroops) | XLM |
|------|---------------|-----|
| `record_visit` (paid visit) | 2,962,028 | 0.296 |
| `record_visit` replay (failed) | 17,362 | 0.002 |
| `pass_audit` | 29,784 | 0.003 |
| `settle` | 24,922 | 0.002 |
| `attest_outcome` | 1,948,274 | 0.195 |
| `post_beacon` | 21,845 | 0.002 |
| `fx_oracle.set_price` | 692,758 | 0.069 |
| `enroll` | 4,518,978 | 0.452 |

### Real hardware runs

Checklists in [docs/hardware-run.md](docs/hardware-run.md). The desktop run used the first version of the contract, `CACIBNRP46FCPXGXTAB2M2TUPYHLPCP34KU373VWLNR3RQYS74AOOTOS`, which paid a flat 3 TUSD per visit, before the beacon, audits and rupiah tariff. Its signed authenticatorData shows user present, no user verification, and signature counter 7.

| Item | YubiKey over USB, Windows desktop | YubiKey over USB-C, Android phone |
|------|-----------------------------------|-----------------------------------|
| Browser | Chrome on Windows, `http://localhost:8787` (also tried in Edge; the hashes below are from Chrome) | _pending_ |
| `care_program` contract | [`CACIBNRP…AOOTOS`](https://stellar.expert/explorer/testnet/contract/CACIBNRP46FCPXGXTAB2M2TUPYHLPCP34KU373VWLNR3RQYS74AOOTOS) | _pending_ |
| Enroll | [`b694ba16…35761a75`](https://stellar.expert/explorer/testnet/tx/b694ba163cda881272dca1fc89e8f01a8537847a549fadc9f4238c9b35761a75) | _pending_ |
| Paid visit | [`3b273183…3f16c790`](https://stellar.expert/explorer/testnet/tx/3b27318300d9584e6f99abe48d748f551481d2197a10ced770da8b8b3f16c790) (3 TUSD) | _pending_ |
| Replay rejected | [`d71dbb6f…0a3c409d`](https://stellar.expert/explorer/testnet/tx/d71dbb6f421b70694db4c6a503f9eee4fbd4847c23402f1c9f6870cf0a3c409d) (`NonceUsed`) | _pending_ |
| Video | _pending_ | _pending_ |

## Threat model

Full self-review with findings and severities: [docs/security-notes.md](docs/security-notes.md).

**Built and tested** (`contracts/care_program/src/test.rs`):

| Attack | Defense |
|--------|---------|
| Forged visit | secp256r1 signature from the enrolled card's key, verified on-chain |
| Replaying a signed visit | The nonce's payout record is persistent and never deleted (`NonceUsed`) |
| Redirecting payment to another kader | Kader address is inside the signed challenge (`BadClientData`) |
| Changing service, nonce or beacon after signing | Same (`BadClientData`) |
| Signing visits ahead of time with a kept card | Visit must carry the beacon posted today (`BadBeacon`), and the UTC day is inside the signed challenge |
| Several assertions from one tap or a kept card | One paid visit per patient per UTC day, whichever kader submits (`DailyLimit`) |
| A kept card tapped every day | Part of each payment is held; a random share of visits needs a second tap in front of a registered auditor, or the held share returns to the program |
| Retrying a visit until it is not drawn for audit | The draw is hidden from callers and meters identical resources either way, checked natively and in the built Wasm |
| Using a visit tap as an audit tap | Visit and audit statements are distinct enum variants inside the challenge (`BadClientData`) |
| A wrong or manipulated exchange rate | Stale or future prices refused (`StalePrice`); payments above the policy cap refused (`PriceOutOfBounds`) |
| Held funds spent on new visits | New payments can only use the balance minus held shares (`InsufficientFunds`) |
| Bonus claimed twice, or by a kader who never visited | Once per patient (`BonusAlreadyPaid`), only for a kader with paid visits (`NotEligible`) |
| Reusing a signature at another program or network | Challenge includes the contract address, which is network-specific |
| Assertion made for another site | `rpIdHash` must equal the stored `sha256(RP_ID)` (`BadRpId`) |
| Signature without a physical tap | User-present flag required (`UserNotPresent`) |
| Cloned card | Signature counter must increase when non-zero (`CounterNotIncreasing`) |
| Signature malleability | Host rejects high-S, clients normalize |
| Unauthorized role calls | Admin, operator, auditor and clinician functions each `require_auth` on the stored role |
| Underfunded program burning nonces | A failed payment rolls back, so the same signature pays later (`TransferFailed`, `InsufficientFunds`) |

**Residual risk:** a tap proves the card was present, not that care happened. The audit only works if the auditor sees the patient hold the card, and the operator, auditors and clinicians are trusted roles (security notes F-01, F-13 to F-15). Card and role revocation and a donor-controlled sweep are on the roadmap (F-02, F-03).

## Privacy

- No health data, names or ID numbers go on-chain. The contract stores a random 32-byte patient handle, the card's public key and credential ID, a counter, payout records, per-kader visit counts and registered role addresses.
- A WebAuthn key is generated per site, so the card's public key here does not link to its use on other sites.
- The link from handle to person exists only at the puskesmas. In this demo that is `app/data/patients.json`, which is gitignored and holds only fictional labels.
- Limits: visit events and transactions publicly link a handle to a kader, a service code and timestamps, and an outcome attestation reveals that a handle finished TB treatment. Membership in a TB program is sensitive. Handle rotation and a ZK privacy mode are designed, not built (security notes F-04).

## Why Stellar

- **On-chain WebAuthn.** Soroban has a native secp256r1 verification host function, so the contract checks the card's signature itself instead of trusting a server. A visit, with its signature check, price conversion, audit draw and token transfer, fits in one transaction (fees above).
- **Oracles as contracts.** SEP-40 gives one interface for price feeds. The same `care_program` reads this repo's USD/IDR feed or Reflector's FX feed without changes.
- **Dollar assets and an anchor network.** The Stellar Asset Contract exposes classic assets such as USDC to contracts, and Stellar's anchor network is the intended route for a rupiah payout through a licensed partner (designed).
- **Fee sponsorship by design.** `record_visit` and `settle` need no account signature, so any relayer can pay the fee. Neither the kader nor the patient needs XLM.
- **Contract features used here:** constructors (`__constructor`), typed `#[contracterror]` codes, `#[contractevent]` events, the ledger PRNG, persistent storage with TTL extension, temporary storage for daily entries.

## Prior art

- **Simprints:** biometric verification of beneficiaries in health programs.
- **M-TIBA:** donor-funded health wallets.
- **99DOTS:** adherence reporting by phone calls, with health-worker confirmations.
- **Stellar Aid Assist** ([stellar.org/aidassist](https://stellar.org/aidassist)): disbursing aid to people on Stellar.

Positioning: Aid Assist pays people. Proof of Care pays for care, and the patient's own signature triggers the payment.

## Designed, not built

None of these exist in code yet. They are the product design around the flow above, and work on them continues in this order.

- Caregiver delegation via Protocol 27 delegated auth
- Per-grant deposit addresses via Protocol 30 muxed contract addresses, plus CCTP
- Sponsored fees via OpenZeppelin Relayer
- Smart Account Kit context rules
- A ZK privacy mode (RISC Zero batch proofs)
- A rupiah off-ramp through a licensed partner. Crypto cannot be used as payment in Indonesia ([Warta Ekonomi, on OJK](https://wartaekonomi.co.id/read585866/ojk-tegaskan-kripto-tak-bisa-jadi-alat-pembayaran-di-indonesia)), so production would keep USDC in donor escrow and pay kader in rupiah through a licensed partner.

## Field notes

Conversations with a TB program holder, TB kader and puskesmas TB staff. Roles only: no names, no patient data.

- **How kader are paid today:** a flat amount per month. A visit is evidenced only by a signature and a photo.
- **What a verified tap changes:** payment can follow each visit as soon as proof of care is established, instead of a flat monthly amount.
- **Reaction to the card or key tap:** the concept was not yet fully clear to them, but they considered the patient's tap better evidence than a photo and a signature alone.

## Roadmap

1. YubiKey runs on the current contract: desktop again, then Android over USB-C, then an NFC card once one is available.
2. The remaining designed items above.
3. Contract: card and role revocation, a donor-controlled sweep, a lower bound on each payment, the patient's tap on outcome attestations (security notes F-02, F-03, F-13, F-15).
4. Handle rotation per treatment episode.
5. Pilot design with a TB program holder.

## Repository layout

| Path | Contents |
|------|----------|
| `contracts/care_program/` | Soroban contract (`lib.rs`, `webauthn.rs`, `oracle.rs`, `b64.rs`) and its tests |
| `contracts/fx_oracle/` | SEP-40 USD/IDR price feed written by the operator, and its tests |
| `app/src/` | `server.ts` (console + relayer), `webauthn.ts` (DER, SPKI, base64url, software authenticator), `stellar.ts` (RPC, clients, error and event decoding), `program.ts` (policy, rupiah helpers), `operator.ts` and `fx.ts` (beacon and rate upkeep) |
| `app/scripts/` | `check.ts`, `setup.ts`, `demo.ts` |
| `app/test/` | vitest tests for `webauthn.ts` and `program.ts` |
| `web/` | Vite + TypeScript mobile web app, and `e2e/` virtual-authenticator test |
| `deployments/testnet.json` | Public IDs and transaction hashes of the latest run (no secrets) |
| `docs/` | Hardware run checklist, security notes, screenshots |

## Builder

A medical doctor in primary care in South Kalimantan, Indonesia, who is also a smart contract security auditor.

## License

[MIT](LICENSE)
