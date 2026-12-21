# Proof of Care

**No tap, no pay.** A community health worker (kader) is paid from a donor-funded Stellar contract only when the patient taps their own FIDO2 NFC card, or touches a USB security key, and its WebAuthn signature is verified on-chain.

> Testnet only. Nothing here touches mainnet or real money. Never enroll a real patient.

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
    participant K as Kader phone (web app)
    participant C as Patient FIDO2 card
    participant S as Console + relayer (Node)
    participant P as care_program (Soroban)
    participant T as TUSD (Stellar Asset Contract)
    K->>S: POST /api/visit/challenge {patient}
    S->>P: simulate challenge(visit)
    P-->>S: sha256(contract address || visit)
    S-->>K: challenge, nonce
    K->>C: navigator.credentials.get over NFC or USB (tap or touch)
    C-->>K: authenticatorData, clientDataJSON, DER signature
    K->>S: POST /api/visit/submit
    S->>P: record_visit(visit, authData, clientDataJSON, sig), relayer pays the fee
    P->>P: kader, patient, nonce, RP ID, tap flag, challenge, counter, secp256r1_verify
    P->>T: transfer(program, visit.kader, 3 TUSD)
    P-->>K: tx hash, balance before and after
```

1. **Setup.** A test dollar asset (TUSD) and its Stellar Asset Contract are deployed. `care_program` is deployed with `admin`, `token`, `sha256(RP_ID)` and a tariff of 3 TUSD, then funded with 1000 TUSD. One kader is registered and one card enrolled. The card's P-256 public key is stored against a random 32-byte patient handle.
2. **Visit.** The kader picks the patient in the web app. The server builds a `Visit {patient, kader, service, nonce}` and gets the challenge by simulating `challenge(visit)`. The patient taps the card, which signs a WebAuthn assertion over that challenge.
3. **Submit.** A relayer account submits `record_visit`. The function has no `require_auth`: the card signature is the only authority, and the payee is inside what the card signed.
4. **Pay.** The contract checks, in order: kader registered, patient enrolled, nonce unused, RP ID hash, user-present flag, `clientDataJSON` type and challenge, signature counter. It then verifies the secp256r1 signature over `authData || sha256(clientDataJSON)` and transfers the tariff to `visit.kader`.
5. **Proof.** The UI shows the transaction hash and the kader's balance before and after. Replaying the same signature fails with `NonceUsed`, in simulation and on-chain.

| | |
|---|---|
| ![Visit](docs/screenshots/visit.png) | ![Paid, then replay rejected](docs/screenshots/replay.png) |

Screenshots from `make e2e`: the real web app on a Pixel 7 viewport, with Chrome's virtual authenticator as an NFC card, against the canonical deployment below. The kader balance before the visit includes earlier test payments on the same deployment.

## What is real, simulated, or designed

| Part | Status |
|------|--------|
| `care_program` contract on Stellar testnet, with WebAuthn verification on-chain (secp256r1 host function) | **Real** |
| Payment to the kader, replay rejection, kader-swap rejection | **Real**, on testnet, hashes below |
| TUSD | **Simulated dollar.** A classic asset issued by a throwaway testnet account, used through its Stellar Asset Contract. Not USDC. |
| Patient card in `make demo` | **Simulated.** A software P-256 authenticator in Node that emits the same bytes as a U2F key over NFC. |
| Patient card in `make e2e` | **Simulated.** Chrome's virtual authenticator driving the real web UI twice: U2F over NFC on a phone viewport, then CTAP2 over USB on a desktop viewport. |
| NFC card on a real phone | **Not tested on hardware.** No NFC card was available. NFC is covered only by Chrome's virtual NFC authenticator in `make e2e`. |
| USB security key (YubiKey) in a desktop browser | **Real.** A YubiKey over USB, in Chrome on Windows, enrolled and signed a visit that paid the kader on testnet. The replay failed on-chain. Hashes in "Real hardware runs" below. |
| YubiKey over USB-C on an Android phone | **Planned.** Checklist in [docs/hardware-run.md](docs/hardware-run.md). |
| Console and relayer server | **Real code**, local development server without login (binds to 127.0.0.1). |
| Patients | **Fictional** labels ("Patient A") and random handles. |
| Everything in "Designed, not built" | **Designed only.** No code in this repo. |

## How to run

### Prerequisites

- Node.js 22.12 or newer
- Rust via [rustup](https://rustup.rs). `rust-toolchain.toml` pins Rust 1.98.1 with the `wasm32v1-none` target, so the contract builds to the same bytes as the deployed one. Install it with `rustup toolchain install` in the repo
- Stellar CLI 30.0.1 or newer ([install](https://developers.stellar.org/docs/tools/cli/install-cli))
- `make` (on Windows use the npm scripts: `npm ci`, then `npm run <target>`)
- Internet access to Stellar testnet and friendbot

```bash
make check      # verifies versions and that testnet is reachable on protocol 30
```

### One command

```bash
make demo
```

This installs dependencies, generates fresh keys, funds them with friendbot, deploys TUSD and a fresh `care_program`, enrolls a software card, pays one visit, replays it, and swaps in a second kader after signing. It prints transaction hashes and explorer links, writes `deployments/testnet.json` (public values) and `.env` (secrets, gitignored), and exits non-zero if any check fails. From a clean clone it took 2 min 23 s on the author's machine. Every run deploys new contracts, so it keeps working after testnet resets. Expected output is in [AGENTS.md](AGENTS.md#expected-output-of-make-demo).

### Tests (no network)

```bash
make test       # 30 contract tests, TypeScript typecheck, 15 vitest tests
make lint       # cargo fmt --check, clippy -D warnings
```

### Dev mode with a security key

```bash
make setup      # fresh deployment for the web app
make dev        # builds web/, serves console + relayer on http://localhost:8787
```

Plug a USB security key into the same computer, open `http://localhost:8787` in Chrome or Edge, enroll the key, then record a visit. On an Android phone with the key in its USB-C port, forward the port over wireless debugging first (`adb reverse tcp:8787 tcp:8787`). Full checklists: [docs/hardware-run.md](docs/hardware-run.md). Check without hardware: keep `make dev` running and run `make e2e`.

## Deployment on testnet

Canonical run of `make demo` from a clean clone, 2026-12-21, followed by `make e2e` on the same deployment. All hashes were re-checked with the RPC `getTransaction` method. The `make demo` values are in [deployments/testnet.json](deployments/testnet.json) until a new `make setup` or `make demo` overwrites that file. Testnet resets may remove these entries. Rerun `make demo` to reproduce.

| Item | Value |
|------|-------|
| `care_program` contract | [`CACIBNRP46FCPXGXTAB2M2TUPYHLPCP34KU373VWLNR3RQYS74AOOTOS`](https://stellar.expert/explorer/testnet/contract/CACIBNRP46FCPXGXTAB2M2TUPYHLPCP34KU373VWLNR3RQYS74AOOTOS) |
| Wasm hash | `79ba2af08056e263f9f9a3ca69acb882e3bb850652675bd0d13183885528132c`. CI rebuilds these exact bytes with the toolchain pinned in `rust-toolchain.toml` and reports the comparison |
| TUSD Stellar Asset Contract | [`CBHSJFGIT6YXICXVMUWBP2X3OQHSNVNU5KW7K4I4Z243BSGKSPJDXZRZ`](https://stellar.expert/explorer/testnet/contract/CBHSJFGIT6YXICXVMUWBP2X3OQHSNVNU5KW7K4I4Z243BSGKSPJDXZRZ) |
| Kader | [`GCK4MLA4SLZO7MJ2DAP7DPDPYGX47IMNAJTCAVMWW3BNLGDWY3YVMIZY`](https://stellar.expert/explorer/testnet/account/GCK4MLA4SLZO7MJ2DAP7DPDPYGX47IMNAJTCAVMWW3BNLGDWY3YVMIZY) |
| Deploy `care_program` | [`fa1cc15a…9d67c76c`](https://stellar.expert/explorer/testnet/tx/fa1cc15a10934543073fdd3f38453c10e98b495ebd4351018a73ff1a9d67c76c) |
| Fund program (mint 1000 TUSD) | [`0a549757…c651604a`](https://stellar.expert/explorer/testnet/tx/0a549757f16a8e07c947fc937a6220c7354ab4f458a7e4e1622f5705c651604a) |
| Register kader | [`82280152…25ed6cbe`](https://stellar.expert/explorer/testnet/tx/82280152d482a502e1b63288582100c5e02cf22cc9306720406eb06925ed6cbe) |
| Enroll software card | [`c07d55c4…26bd247c`](https://stellar.expert/explorer/testnet/tx/c07d55c46eebfd91f449905c03445f2d16e833703f18e2b70e83935926bd247c) |
| **Paid visit** (kader 0 to 3 TUSD) | [`f45dad34…eb927419`](https://stellar.expert/explorer/testnet/tx/f45dad348e5152fdd9d93b5b1a974cc49b07f3e323e8cb07231f0fd0eb927419) |
| **Replay, rejected on-chain** (`NonceUsed`, failed tx) | [`bcf94b30…82279d10`](https://stellar.expert/explorer/testnet/tx/bcf94b303e4f01c066526a5a64903f2792eb7c457d33975ccdc0d7c582279d10) |
| Web app, virtual NFC card: enroll | [`999a7bb5…89fbbb0f`](https://stellar.expert/explorer/testnet/tx/999a7bb580eaaab35ca18546fc3fa9313bed31374a9bb3945963ffe189fbbb0f) |
| Web app, virtual NFC card: paid visit (kader 6 to 9 TUSD) | [`e320ad5b…7c556cac`](https://stellar.expert/explorer/testnet/tx/e320ad5b23205042ebdb7fcbd29e28d240b50daecf491164efbb3ed87c556cac) |
| Web app, virtual NFC card: replay rejected on-chain | [`aa691cf5…d55ead1c`](https://stellar.expert/explorer/testnet/tx/aa691cf52f15da597ac7abf0c151caf0be406a6903bac727f2c899ddd55ead1c) |
| Web app, virtual USB key: enroll | [`dc14b847…9eb5704b`](https://stellar.expert/explorer/testnet/tx/dc14b8476f71fe27e089776e2f1fae0db378183c251e0f25c5bfde929eb5704b) |
| Web app, virtual USB key: paid visit (kader 9 to 12 TUSD) | [`6dcb05ec…5a0a63ef`](https://stellar.expert/explorer/testnet/tx/6dcb05ec203d2da8c54520aa5a67422be616214614b72a7f3da069725a0a63ef) |
| Web app, virtual USB key: replay rejected on-chain | [`ed5ca0fb…3904a108`](https://stellar.expert/explorer/testnet/tx/ed5ca0fb2855ad4db30138f78e05ce1a83318fd54e9603aaebd9be493904a108) |

The paid visit was charged 1,629,919 stroops (0.163 XLM) in network fees, including rent for the new nonce entry. The rejected replay was charged 11,098 stroops.

### Real hardware runs

Checklists in [docs/hardware-run.md](docs/hardware-run.md). The desktop run used the canonical deployment above. Its signed authenticatorData shows user present, no user verification, and signature counter 7.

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
| Replaying a signed visit | Single-use nonce in persistent storage (`NonceUsed`) |
| Redirecting payment to another kader | Kader address is inside the signed challenge (`BadClientData`) |
| Changing service or nonce after signing | Same (`BadClientData`) |
| Reusing a signature at another program or network | Challenge includes the contract address, which is network-specific |
| Assertion made for another site | `rpIdHash` must equal the stored `sha256(RP_ID)` (`BadRpId`) |
| Signature without a physical tap | User-present flag required (`UserNotPresent`) |
| Cloned card | Signature counter must increase when non-zero (`CounterNotIncreasing`) |
| Signature malleability | Host rejects high-S, clients normalize |
| Non-admin enrolling cards or registering kaders | `admin.require_auth()` |
| Underfunded program burning nonces | Failed transfer returns `TransferFailed` and rolls back, so the same signature pays later |

**Designed, not built:** the main residual risk is that a tap proves the card was present, not that care happened. A kader could keep a patient's card. The daily beacon, audit lottery, split payouts with an audit window and clinician-attested outcome bonus below are the designed answers. Card and kader revocation and a per-patient daily rate limit are on the roadmap (security notes F-02, F-05).

## Privacy

- No health data, names or ID numbers go on-chain. The contract stores a random 32-byte patient handle, the card's public key and credential ID, a counter, used nonces and registered kader addresses.
- A WebAuthn key is generated per site, so the card's public key here does not link to its use on other sites.
- The link from handle to person exists only at the puskesmas. In this demo that is `app/data/patients.json`, which is gitignored and holds only fictional labels.
- Limits: visit events and transactions publicly link a handle to a kader, a service code and timestamps. Membership in a TB program is sensitive. Handle rotation and a ZK privacy mode are designed, not built (security notes F-04).

## Why Stellar

- **On-chain WebAuthn.** Soroban has a native secp256r1 verification host function, so the contract checks the card's signature itself instead of trusting a server. One verification plus a token transfer fit in one transaction costing about 0.16 XLM on testnet (above).
- **Dollar assets and an anchor network.** The Stellar Asset Contract exposes classic assets such as USDC to contracts, and Stellar's anchor network is the intended route for a rupiah payout through a licensed partner (designed).
- **Fee sponsorship by design.** `record_visit` needs no account signature, so any relayer can pay the fee. Neither the kader nor the patient needs XLM.
- **Contract features used here:** constructors (`__constructor`), typed `#[contracterror]` codes, `#[contractevent]` events, persistent storage with TTL extension.

## Prior art

- **Simprints:** biometric verification of beneficiaries in health programs.
- **M-TIBA:** donor-funded health wallets.
- **99DOTS:** adherence reporting by phone calls, with health-worker confirmations.
- **Stellar Aid Assist** ([stellar.org/aidassist](https://stellar.org/aidassist)): disbursing aid to people on Stellar.

Positioning: Aid Assist pays people. Proof of Care pays for care, and the patient's own signature triggers the payment.

## Designed, not built

None of these exist in code. They are the product design around the one flow above.

- A daily beacon, checked against pre-signed visits
- An audit lottery with card-possession checks
- Split payouts with an audit window
- An outcome bonus attested by a clinician
- Caregiver delegation via Protocol 27 delegated auth
- Per-grant deposit addresses via Protocol 30 muxed contract addresses, plus CCTP
- Rupiah tariffs via an oracle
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

1. Android phone run with the YubiKey over USB-C, then a run with an NFC card once one is available.
2. Contract: card and kader revocation, a per-patient daily rate limit, a donor-controlled sweep (security notes F-02, F-03, F-05).
3. Handle rotation per treatment episode.
4. Pilot design with a TB program holder, then the designed items above in order of risk reduced.

## Repository layout

| Path | Contents |
|------|----------|
| `contracts/care_program/` | Soroban contract and its tests |
| `app/src/` | `server.ts` (console + relayer), `webauthn.ts` (DER, SPKI, base64url, software authenticator), `stellar.ts` (RPC, clients, error decoding) |
| `app/scripts/` | `check.ts`, `setup.ts`, `demo.ts` |
| `app/test/` | vitest tests for `webauthn.ts` |
| `web/` | Vite + TypeScript mobile web app, and `e2e/` virtual-authenticator test |
| `deployments/testnet.json` | Public IDs and transaction hashes of the latest run (no secrets) |
| `docs/` | Hardware run checklist, security notes, screenshots |

## Builder

A medical doctor in primary care in South Kalimantan, Indonesia, who is also a smart contract security auditor.

## License

[MIT](LICENSE)
