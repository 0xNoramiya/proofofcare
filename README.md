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
9. **Caregiver delegation.** A patient who cannot tap, such as a young child or someone too ill, can be enrolled through a caregiver's card. The caregiver's card becomes a `card_account`, a Stellar custom account whose `__check_auth` verifies one WebAuthn assertion. The patient gets a `patient_account` that checks no signature itself: it delegates to its registered caregivers' accounts using Protocol 27 delegated authorization (CAP-71), and it authorizes only `record_visit_for` and `pass_audit_for` on its own program. `record_visit_for` runs the same checks and pays the same way as `record_visit`, then requires the patient account's authorization of the visit. The relayer still pays the fee. Audits work the same way: the auditor and the caregiver's tap together.
10. **Per-grant deposit addresses.** Each grant has its own deposit address: the program's contract address with the grant ID attached, a muxed contract address (`W...`, Protocol 30). A donor sends TUSD to it with an ordinary token transfer from any Stellar wallet. The program receives the funds, and the token's `transfer` event carries the grant ID (`to_muxed_id`), so anyone can total each grant's deposits from public events. The console's Payouts page lists them.

    USDC from other chains reaches the same addresses through Circle's CCTP. A donor burns USDC on Arc testnet and names this repo's `grant_receiver` contract on Stellar as the mint recipient, with the grant's address in the burn's hook data. Once Circle attests the burn, anyone submits it to `grant_receiver.receive`. That call has Circle's MessageTransmitter mint the USDC and forwards exactly the minted amount to the grant's address. Circle's own forwarder contract on Stellar rejects `W...` recipients (it was built with an SDK that predates them, checked in a local test against its deployed Wasm), which is why the receiver exists. The receiver accepts only its program's grant addresses.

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
| Caregiver delegation (Protocol 27, CAP-71): patient account, caregiver card account, visit and audit through the caregiver's tap | **Real**, on testnet, hashes below. Cards simulated: a software authenticator in `make demo`, Chrome's virtual USB key in `make e2e`. Not yet run with a hardware key |
| Fees paid by a self-hosted OpenZeppelin Relayer (fee bump) | **Real**, on testnet, hashes below. Optional `make relayer` runs OpenZeppelin Relayer 1.10.0 in Docker on this machine. The transaction's source pays nothing; the relayer's testnet account pays the fee |
| USDC from Arc testnet into a grant's deposit address (Circle CCTP v2) | **Built, not yet run end to end.** `grant_receiver` and a care_program paid in Circle's testnet USDC are deployed on testnet (`make cctp`), and a simulation with a sample message passed the receiver's checks and reached Circle's MessageTransmitter. The burn on Arc waits for testnet USDC from Circle's faucet, and Circle's attestation service must be reachable |
| Per-grant deposit addresses (Protocol 30 muxed contract addresses) | **Real**, on testnet, hashes below. The donor is a throwaway testnet account. The contract keeps one pool: grant totals come from events, not from separate balances |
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
- Optional: Docker with Compose, for `make relayer`

```bash
make check      # verifies versions and that testnet is reachable on protocol 30
```

### One command

```bash
make demo
```

This installs dependencies, generates fresh keys, funds them with friendbot, deploys TUSD, `fx_oracle` and a fresh `care_program`, and registers the roles. It then runs 29 checks against testnet with software cards:

- the rupiah quote, and a deliberately wrong rate refused by the cap;
- the kader swap, the paid visit and its held share, and the replay;
- the beacon and the daily limit;
- the audit lottery, a passed audit, an expired audit and a settlement after the window;
- the outcome bonus and its limits;
- caregiver delegation: a stranger's card refused, a visit paid and an audit passed by the caregiver's tap, the replay;
- deposits to two grants' deposit addresses;
- the Reflector quote;
- a visit whose fee the OpenZeppelin Relayer pays (only after `make relayer`, otherwise one `SKIP`).

It prints transaction hashes and explorer links, writes `deployments/testnet.json` (public values) and `.env` (secrets, gitignored), and exits non-zero if any check fails. It takes about 8 minutes, 2 of them waiting for an audit window. Every run deploys new contracts, so it keeps working after testnet resets. Expected output is in [AGENTS.md](AGENTS.md#expected-output-of-make-demo).

### Tests (no network)

```bash
make test       # contract tests (50 care_program, 5 card_account, 5 patient_account, 4 grant_receiver, 2 fx_oracle, 1 webauthn), TypeScript typecheck, 29 vitest tests
make lint       # cargo fmt --check, clippy -D warnings
```

### Dev mode with a security key

```bash
make setup      # fresh deployment for the web app
make dev        # builds web/, serves console + relayer on http://localhost:8787
make relayer    # optional, before make dev: fees paid by an OpenZeppelin Relayer in Docker
make cctp       # optional: USDC from Arc testnet to a grant's address with Circle CCTP, then a paid visit
```

Plug a USB security key into the same computer, open `http://localhost:8787` in Chrome or Edge, enroll the key, then record a visit. The Payouts tab runs audits and settlements, and the Outcomes tab attests outcomes. On an Android phone with the key in its USB-C port, forward the port over wireless debugging first (`adb reverse tcp:8787 tcp:8787`). Full checklists: [docs/hardware-run.md](docs/hardware-run.md). Check without hardware: keep `make dev` running and run `make e2e`.

## Deployment on testnet

Canonical run of `make demo` on 2026-12-21 (UTC), followed by `make e2e` on the same deployment. `make relayer` was running, so the web app's visits and settlements went out as fee bumps paid by the OpenZeppelin Relayer's account. All hashes were re-checked with the RPC `getTransaction` method. The values are also in [deployments/testnet.json](deployments/testnet.json) until a new `make setup` or `make demo` overwrites that file. Testnet resets may remove these entries. Rerun `make demo` to reproduce.

| Item | Value |
|------|-------|
| `care_program` contract | [`CB2FMEMLZ4OJOOSZHPOH3ZFM5DWK2NKI7TD6S5P7BYY3BCDT7YDUF5ZP`](https://stellar.expert/explorer/testnet/contract/CB2FMEMLZ4OJOOSZHPOH3ZFM5DWK2NKI7TD6S5P7BYY3BCDT7YDUF5ZP) |
| `care_program` Wasm hash | `aec88e5a6634bb2f3598238ce80ffe18961703fe7a3e341ecae16f333ddd869b` |
| `fx_oracle` contract | [`CCWPWG3K4KFLTUMVXYLWUTYVFDRBME4K7XTNEZLSIENJNSN7M2ARQULJ`](https://stellar.expert/explorer/testnet/contract/CCWPWG3K4KFLTUMVXYLWUTYVFDRBME4K7XTNEZLSIENJNSN7M2ARQULJ) |
| `fx_oracle` Wasm hash | `137bdb43e77701a2b1cbde1a1590a7c1844b24f0a08ff79b759077d447bb99b6` |
| `card_account` Wasm hash (uploaded by setup) | `2e86eecb69b3b948c084eef352c09850b9fd1b0abd71b725cc769d4569cafb23` |
| `patient_account` Wasm hash (uploaded by setup) | `7acd129714deced10798930a7231623bad779458435e0801d2274fc91d307174` |
| TUSD Stellar Asset Contract | [`CDZMQBCSITV5ID3DOBPWVQVJ42IGU72WTGIM6DP6CYDQ2YRPXDKOSNMP`](https://stellar.expert/explorer/testnet/contract/CDZMQBCSITV5ID3DOBPWVQVJ42IGU72WTGIM6DP6CYDQ2YRPXDKOSNMP) |
| Kader | [`GAOMINZGOEP2JOENYJ7HOOJ5OS7QVR7WC36G3FCW77FE7ZFHGLRDQOBL`](https://stellar.expert/explorer/testnet/account/GAOMINZGOEP2JOENYJ7HOOJ5OS7QVR7WC36G3FCW77FE7ZFHGLRDQOBL) |
| Auditor | [`GCEW3OCMIUCGKRC6VWEOPSMRGLC23CCYYX3ITX2PHFA6V5476V2QXJSZ`](https://stellar.expert/explorer/testnet/account/GCEW3OCMIUCGKRC6VWEOPSMRGLC23CCYYX3ITX2PHFA6V5476V2QXJSZ) |
| Clinician | [`GC37GRHHPQDQYLDHYHB2FR6ALMVN4NQTF3YMBG7VNW3ST7JNMTVVEHEX`](https://stellar.expert/explorer/testnet/account/GC37GRHHPQDQYLDHYHB2FR6ALMVN4NQTF3YMBG7VNW3ST7JNMTVVEHEX) |
| Deploy `fx_oracle` | [`775c0953…8d8e19db`](https://stellar.expert/explorer/testnet/tx/775c095376525fd19b983ccc09d3530fb7323272bec386baad8328d08d8e19db) |
| Post USD/IDR rate (1 USD = 18380 IDR, ECB, 2026-12-21) | [`01ca9e8d…3f72e997`](https://stellar.expert/explorer/testnet/tx/01ca9e8dc7353fbec9a6481ca31a23af8b34d2e71ed81e034de989da3f72e997) |
| Deploy `care_program` | [`cb85515c…85c61f8d`](https://stellar.expert/explorer/testnet/tx/cb85515c68f0bc4967e87ac8a6a5927837c386e348fd8bfe9e4cd86785c61f8d) |
| Fund program (mint 1000 TUSD) | [`745bbf58…09b81b9a`](https://stellar.expert/explorer/testnet/tx/745bbf58ff9aa99f5a6edf308c4eab1802cd4570791f59f7181b912609b81b9a) |
| Register kader, auditor, clinician | [`13b007bb…34ba0f90`](https://stellar.expert/explorer/testnet/tx/13b007bb0c95244d531b78283c0c3bd68b6afeb64078fb6e1b36f2de34ba0f90), [`8082cf12…aabb57c2`](https://stellar.expert/explorer/testnet/tx/8082cf12e26e3b6e421aa8962a5c0d5e642f05466ad1406f0e98ee15aabb57c2), [`e5fdfecb…439ff64d`](https://stellar.expert/explorer/testnet/tx/e5fdfecbfd211728b346facfb296f33deeee2e1da1fb05f9eeca55a4439ff64d) |
| Post today's beacon | [`605e77aa…ccacca35`](https://stellar.expert/explorer/testnet/tx/605e77aa104b14971def1a400aeb306f96a56efd142b3d77116d3ed4ccacca35) |
| Enroll software card | [`8fbff1a2…c08a0331`](https://stellar.expert/explorer/testnet/tx/8fbff1a2a7faff947e74031453c34affef42342f86ca9711bc124075c08a0331) |
| **Paid visit** (Rp 50.000 = 2.7203482 TUSD: 1.9042437 paid, 0.8161045 held) | [`e75dd979…350c47a4`](https://stellar.expert/explorer/testnet/tx/e75dd9799ee1980ab4dfa20172f21cd038ef982b9910f53e47cbdd74350c47a4) |
| **Replay, rejected on-chain** (`NonceUsed`, failed tx) | [`b138cdf6…1369727d`](https://stellar.expert/explorer/testnet/tx/b138cdf6b2922e86ce74f467c5bbf39bab4482cdf7c60bf9fba4d3951369727d) |
| Wrong rate posted (1 USD = 5000 IDR), quote refused with `PriceOutOfBounds`, rate restored | [`54097b5b…80a82628`](https://stellar.expert/explorer/testnet/tx/54097b5bc7e8d6fddac87abe572732a8a3e763c573edfb2271873c7a80a82628), [`200fd5f2…25dbec4d`](https://stellar.expert/explorer/testnet/tx/200fd5f25d6a931e0dfb2b0aa161c128f8f25ce989550f464c9ba08625dbec4d) |
| Audit lottery: further visits, one per patient, 5 of 6 drawn in total | [`60d7ab68…d65e8792`](https://stellar.expert/explorer/testnet/tx/60d7ab688ac84fc7b1287cc7101b9bf96517daa1256374297177ad07d65e8792) (drawn), [`7636e276…0d9b0288`](https://stellar.expert/explorer/testnet/tx/7636e276fb3a709bb28d5e4a3d94eedaaafb8f5a2c91a71733376db30d9b0288) (drawn), [`1b342c7d…4be59dfa`](https://stellar.expert/explorer/testnet/tx/1b342c7d5704ee8b5ea7826d553f0adeaca4d21cfca5ed7750ba323f4be59dfa) (drawn), [`169ed41b…9ba2159c`](https://stellar.expert/explorer/testnet/tx/169ed41bbcb815fb2661d6c30621098812adfc1781352a20e8f0d83a9ba2159c) (drawn), [`51e0b3c4…71e9f899`](https://stellar.expert/explorer/testnet/tx/51e0b3c4703039a66e3a1534beb9855befdfaffb23e866a2ad7fe28571e9f899) (not drawn) |
| **Audit passed** (second tap, held share released) | [`3b8d8e0e…6e37f872`](https://stellar.expert/explorer/testnet/tx/3b8d8e0eb806ceedebdc22f6722606292eeb61b11ecd6f323f83422a6e37f872) |
| Audit nobody passed, settled after the window (held share returned to the program) | [`357fa0d9…9909886a`](https://stellar.expert/explorer/testnet/tx/357fa0d998f7dd65739a049dba654bee684918b165aa3953f7139ffd9909886a) |
| Undrawn visit settled after the window (held share released by the relayer) | [`89f3b2ef…08057b0e`](https://stellar.expert/explorer/testnet/tx/89f3b2eff450f1a5fca4ac4d41a0d17e113f5e70aef9fe6c7d3d821b08057b0e) |
| **Outcome bonus** (Rp 100.000 = 5.4406964 TUSD) | [`46758f9b…2fd253ee`](https://stellar.expert/explorer/testnet/tx/46758f9bd9d4cded741a4e2b0672e8b8e5f441f1b7dc9ccc14bc16322fd253ee) |
| Caregiver's card account, deployed | [`CCBBHHLVQP3PTOBLY6NMZYA7W4YS5UNTEBCOLVMLTOUQLY3VCOBKKIY6`](https://stellar.expert/explorer/testnet/contract/CCBBHHLVQP3PTOBLY6NMZYA7W4YS5UNTEBCOLVMLTOUQLY3VCOBKKIY6), [`b03966e7…6834c4b5`](https://stellar.expert/explorer/testnet/tx/b03966e730ebb8aa557dbd9055d1ac4dff8537b93598d34833c6c51c6834c4b5) |
| Patient account (delegates to that card), deployed and enrolled | [`CBFHDNOCOMAPHUZDZV6LEWFTWCU4PXIXONS2QEGZKKZVLQX3BZC4LN4P`](https://stellar.expert/explorer/testnet/contract/CBFHDNOCOMAPHUZDZV6LEWFTWCU4PXIXONS2QEGZKKZVLQX3BZC4LN4P), [`13629c37…1818c8b6`](https://stellar.expert/explorer/testnet/tx/13629c37bf9b4c1dbf79e4ed9b9b90bdb9ac9dcb494a8da9544da7331818c8b6), [`ab9193db…00c4051f`](https://stellar.expert/explorer/testnet/tx/ab9193db88852e5f416bc9c19ec7cc6cec247b5106b6661659c9cdc600c4051f) |
| **Visit paid on the caregiver's tap** (`record_visit_for`, CAP-71 delegation) | [`d69744bb…8ca84ff2`](https://stellar.expert/explorer/testnet/tx/d69744bb59b3346b340a902164f7d0708aa6ffd7401ec66fae0f427f8ca84ff2) |
| Same delegated visit sent again, rejected on-chain (`NonceUsed`, failed tx) | [`bd0109a2…2b9635a5`](https://stellar.expert/explorer/testnet/tx/bd0109a2c8c0ea8db6b825bc4bdb76182b3a9955db6ae49f365675d02b9635a5) |
| A second patient account's visit, drawn for audit; **audit passed on the caregiver's tap** (`pass_audit_for`) | [`1487fc3c…94228c2d`](https://stellar.expert/explorer/testnet/tx/1487fc3c5a5476e2f3feb8869581478e61550ba6d2e9cb10965ca57d94228c2d), [`9e7df52d…d8b580d1`](https://stellar.expert/explorer/testnet/tx/9e7df52d48c2b70ebc316da3552c3d29bf4c06ae68fbf0ec057f9c3ed8b580d1) |
| **Grant deposits** to muxed contract addresses (6 TUSD to grant 1, 4 TUSD to grant 2) | `WB2FME…AAH4BC` [`d33c2df6…56c2495d`](https://stellar.expert/explorer/testnet/tx/d33c2df64d2cfcb7dfb9c85a5832eaf13d821681912f5609187ad81556c2495d), `WB2FME…AAKNSC` [`46a83033…e62b8301`](https://stellar.expert/explorer/testnet/tx/46a83033671d25535dd85a6feca86fc5b21977e184e281c6b3db34d0e62b8301) |
| **Visit with its fee paid by the OpenZeppelin Relayer** (fee bump; source paid nothing) | [`1c8c9d56…023c6d5a`](https://stellar.expert/explorer/testnet/tx/1c8c9d5636768d8063aadf2dc828ae3d920a8807a9a8589cb0fbc4d1023c6d5a), fee account [`GB4OJZHT3AOFDTIQ5Y73TDCGICCVVTEINKGVSO4HSNYZDYGJCVC2UO37`](https://stellar.expert/explorer/testnet/account/GB4OJZHT3AOFDTIQ5Y73TDCGICCVVTEINKGVSO4HSNYZDYGJCVC2UO37) |
| Same contract on Reflector's FX feed (3 EUR = 3.2117629 TUSD) | [`CDUQKQ2YNWOFCY3GX5GIEQCC7CUSGJXPJ3DYU5RTFVXGUKEIGBQJ7T7J`](https://stellar.expert/explorer/testnet/contract/CDUQKQ2YNWOFCY3GX5GIEQCC7CUSGJXPJ3DYU5RTFVXGUKEIGBQJ7T7J) |
| Web app, U2F over NFC: enroll, paid visit, replay rejected | [`c73c56c9…4a6fd4e7`](https://stellar.expert/explorer/testnet/tx/c73c56c9e12cebf189dad128cfd2c19dbce7735192dabf3035af772f4a6fd4e7), [`db8d5373…a0fac943`](https://stellar.expert/explorer/testnet/tx/db8d5373bf5aa095deced63da84c6b3c3643285f9088fa4735add349a0fac943), [`dc2852e9…e9d932c2`](https://stellar.expert/explorer/testnet/tx/dc2852e9d79210d5e8ff2982b7571e0aa9b13b7e1b460c3766e6a303e9d932c2) |
| Web app, U2F over NFC: visit drawn, audit passed after a second tap | [`cf0d688a…78ab7a37`](https://stellar.expert/explorer/testnet/tx/cf0d688a25c73734a9ea417f5ba17c0b3c0c36357996bfad8d103c7778ab7a37) |
| Web app, U2F over NFC: outcome bonus | [`de31de8a…1abea850`](https://stellar.expert/explorer/testnet/tx/de31de8a8894aa58799ba6e94f525763f7969f4183e49c8723a74d691abea850) |
| Web app, CTAP2 over USB: enroll, paid visit, replay rejected | [`56de84fc…e364e829`](https://stellar.expert/explorer/testnet/tx/56de84fcc8a3b1f0bb34e657ccf6546a14cdf030c56f8654330224d9e364e829), [`c78c7ef2…0ee09f5a`](https://stellar.expert/explorer/testnet/tx/c78c7ef2c18736df46122cae44b21745355535215045b1ecaf80cbf30ee09f5a), [`8894daea…d5005216`](https://stellar.expert/explorer/testnet/tx/8894daea02be4afb7ddccd9404ac56f66d23bd102e5d260764240debd5005216) |
| Web app, CTAP2 over USB: visit drawn, audit passed after a second tap | [`a46bbe99…6d8667a7`](https://stellar.expert/explorer/testnet/tx/a46bbe99aa1dbaf4f94e8d14bc014787c6bb5cb6f01d311f4ae8b0bb6d8667a7) |
| Web app, CTAP2 over USB: outcome bonus | [`7890a94b…c35fdd15`](https://stellar.expert/explorer/testnet/tx/7890a94badec688d9f918ca534dd89e575a5b8a6678bdeeb88eac0f7c35fdd15) |
| Web app, caregiver card over USB: enroll, paid visit, replay rejected | [`9ea91896…a09b169d`](https://stellar.expert/explorer/testnet/tx/9ea91896bd1dca97e764fa1a3c3673388e2ce5df0007e77845a55d78a09b169d), [`7eb07f35…405b7720`](https://stellar.expert/explorer/testnet/tx/7eb07f35cbc7c0752377b9208a751982826a4b73d0914a623762811b405b7720), [`e2fc3353…e6b48cdc`](https://stellar.expert/explorer/testnet/tx/e2fc335347efeab94430ed4600abaa2f4f1559cea82c6b80ade8e2dce6b48cdc) |

Network fees charged on this deployment, paid by the relayer, the OpenZeppelin Relayer's account (fee bumps) or the role that signs:

| Call | Fee (stroops) | XLM |
|------|---------------|-----|
| `record_visit` (paid visit) | 3,047,279 | 0.305 |
| `record_visit` replay (failed) | 17,370 | 0.002 |
| `record_visit_for` (paid visit on a caregiver's tap) | 3,055,894 | 0.306 |
| `pass_audit` | 30,220 | 0.003 |
| `pass_audit_for` (caregiver's tap and auditor) | 38,727 | 0.004 |
| `settle` (released) | 25,357 | 0.003 |
| `settle` (audit failed) | 20,653 | 0.002 |
| `attest_outcome` | 2,005,259 | 0.201 |
| `post_beacon` | 22,331 | 0.002 |
| `fx_oracle.set_price` | 712,734 | 0.071 |
| `enroll` | 4,650,160 | 0.465 |
| Deploy a `card_account` | 5,681,923 | 0.568 |
| Deploy a `patient_account` | 5,745,344 | 0.575 |
| `enroll_account` | 2,602,299 | 0.260 |
| TUSD transfer to a grant's deposit address | 6,718 | 0.001 |
| Fee bump of a paid visit, paid by the OpenZeppelin Relayer | 3,051,056 | 0.305 |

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

**Built and tested** (the `test.rs` of each contract):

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
| Someone else's card tapping for a patient enrolled through a caregiver | The patient account accepts only its registered caregivers' accounts as delegates (`UnknownDelegate`), and refuses an entry without one (`NoDelegates`) |
| Using a patient account to authorize anything else | Its `__check_auth` allows only `record_visit_for` and `pass_audit_for` on its own program (`ContextNotAllowed`) |

**Residual risk:** a tap proves the card was present, not that care happened. The audit only works if the auditor sees the patient hold the card, and the operator, auditors and clinicians are trusted roles (security notes F-01, F-13 to F-15). For a patient enrolled through a caregiver, the caregiver's tap stands in for the patient's, and the admin can change that patient's caregivers (F-17, F-18). Card and role revocation and a donor-controlled sweep are on the roadmap (F-02, F-03).

## Privacy

- No health data, names or ID numbers go on-chain. The contract stores a random 32-byte patient handle, the card's public key and credential ID, a counter, payout records, per-kader visit counts and registered role addresses.
- A WebAuthn key is generated per site, so the card's public key here does not link to its use on other sites.
- For a patient enrolled through a caregiver, the handle is also linked on-chain to the patient's account and the caregiver's card account.
- The link from handle to person exists only at the puskesmas. In this demo that is `app/data/patients.json`, which is gitignored and holds only fictional labels.
- Limits: visit events and transactions publicly link a handle to a kader, a service code and timestamps, and an outcome attestation reveals that a handle finished TB treatment. Membership in a TB program is sensitive. Handle rotation and a ZK privacy mode are designed, not built (security notes F-04).

## Why Stellar

- **On-chain WebAuthn.** Soroban has a native secp256r1 verification host function, so the contract checks the card's signature itself instead of trusting a server. A visit, with its signature check, price conversion, audit draw and token transfer, fits in one transaction (fees above).
- **Oracles as contracts.** SEP-40 gives one interface for price feeds. The same `care_program` reads this repo's USD/IDR feed or Reflector's FX feed without changes.
- **Dollar assets and an anchor network.** The Stellar Asset Contract exposes classic assets such as USDC to contracts, and Stellar's anchor network is the intended route for a rupiah payout through a licensed partner (designed).
- **Fee sponsorship by design.** `record_visit` and `settle` need no account signature, so any relayer can pay the fee. Neither the kader nor the patient needs XLM. With `make relayer`, an OpenZeppelin Relayer wraps each transaction in a fee bump and pays from its own account, so the account that signs the transaction spends nothing.
- **Custom accounts and delegated authorization.** A contract can be an account with its own `__check_auth`, and since Protocol 27 (CAP-71) an account can delegate to other accounts. Here a FIDO2 card is an account, and a patient's account delegates to a caregiver's card, without new keys for anyone and without XLM on either account.
- **Muxed contract addresses (Protocol 30).** One contract can hand out a deposit address per grant, and any wallet can pay it with a normal transfer. The grant ID travels in the token's event, with no extra contract code.
- **Contract features used here:** constructors (`__constructor`), typed `#[contracterror]` codes, `#[contractevent]` events, the ledger PRNG, persistent storage with TTL extension, temporary storage for daily entries.

## Prior art

- **Simprints:** biometric verification of beneficiaries in health programs.
- **M-TIBA:** donor-funded health wallets.
- **99DOTS:** adherence reporting by phone calls, with health-worker confirmations.
- **Stellar Aid Assist** ([stellar.org/aidassist](https://stellar.org/aidassist)): disbursing aid to people on Stellar.

Positioning: Aid Assist pays people. Proof of Care pays for care, and the patient's own signature triggers the payment.

## Designed, not built

None of these exist in code yet. They are the product design around the flow above, and work on them continues in this order.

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
| `contracts/care_program/` | Soroban contract (`lib.rs`, `webauthn.rs`, `oracle.rs`) and its tests |
| `contracts/webauthn/` | WebAuthn assertion checks and base64url, shared by `care_program` and `card_account` |
| `contracts/card_account/` | A FIDO2 card as a Stellar custom account, and its tests |
| `contracts/patient_account/` | A patient's account that delegates to caregivers' card accounts (CAP-71), and its tests |
| `contracts/grant_receiver/` | Receives USDC minted by Circle's CCTP and forwards it to a grant's deposit address, and its tests |
| `contracts/fx_oracle/` | SEP-40 USD/IDR price feed written by the operator, and its tests |
| `app/src/` | `server.ts` (console + relayer), `webauthn.ts` (DER, SPKI, base64url, software authenticator), `stellar.ts` (RPC, clients, error and event decoding), `program.ts` (policy, rupiah helpers), `operator.ts` and `fx.ts` (beacon and rate upkeep), `delegation.ts` (account deployment and delegated calls), `grants.ts` (grant deposit addresses and totals), `ozrelayer.ts` (OpenZeppelin Relayer client), `cctp.ts` (Arc burn, attestation, Stellar receive) |
| `app/scripts/` | `check.ts`, `setup.ts`, `demo.ts`, `relayer.ts`, `cctp.ts` |
| `app/test/` | vitest tests for `webauthn.ts`, `program.ts`, `grants.ts` and `cctp.ts` |
| `relayer/` | Docker Compose and config for the optional OpenZeppelin Relayer |
| `web/` | Vite + TypeScript mobile web app, and `e2e/` virtual-authenticator test |
| `deployments/testnet.json` | Public IDs and transaction hashes of the latest run (no secrets) |
| `deployments/cctp-testnet.json` | Public IDs and hashes of the latest `make cctp` run (no secrets) |
| `docs/` | Hardware run checklist, security notes, screenshots |

## Builder

A medical doctor in primary care in South Kalimantan, Indonesia, who is also a smart contract security auditor.

## License

[MIT](LICENSE)
