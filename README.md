# Proof of Care

**No tap, no pay.** A community health worker (kader) is paid from a donor-funded Stellar contract only when the patient taps their own FIDO2 NFC card, or touches a USB security key, and its WebAuthn signature is verified on-chain. The tariff is set in rupiah and converted at an on-chain price. Part of each payment waits for a randomly drawn audit, and a clinician-attested treatment outcome pays a bonus.

**Try it:** [proofofcare.fly.dev](https://proofofcare.fly.dev/#/demo) has a guided visit that needs no card or key: your browser makes a test card, and its tap pays a kader on Stellar testnet. **Open app** is the [full console](https://proofofcare.fly.dev/#/enroll). Enroll a USB security key there, or choose **Use a test card**.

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

1. **Setup.** A test dollar asset (TUSD) and its Stellar Asset Contract are deployed. `fx_oracle`, a SEP-40 price feed, gets the ECB USD/IDR reference rate, posted by an operator key. `care_program` is deployed with an admin, the operator, the token, the oracle, `sha256(RP_ID)` and a policy, then funded with 1000 TUSD. The admin is an OpenZeppelin smart account with two context rules. The admin key's default rule registers two kaders, an auditor and a clinician. An enrollment desk rule lets a second key call only `enroll` and `enroll_account`, for 30 days, and that key is the only admin key the console holds. Enrollment stores a card's P-256 public key against a random 32-byte patient handle.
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

11. **Cash-out.** A kader holding USDC cashes out through a Stellar anchor. The kader's wallet signs the anchor's SEP-10 challenge, opens the anchor's SEP-24 withdrawal form, and sends the USDC to the anchor's account with the memo it gives. The anchor then pays out in local currency. This runs against Stellar's test anchor, whose payout is simulated; a licensed rupiah partner is designed, not built.

12. **Privacy mode.** `care_batch` is a second way to pay, for programs that must not show which patient was visited. Cards are enrolled in a Merkle tree kept off-chain, and the program's admin publishes only its root. Each card signs a challenge that covers `care_batch`, the kader, the day and that day's beacon. At the end of the day a RISC Zero program checks every tap and its card's place in the tree, and produces one Groth16 proof. `care_batch` has the proof verified on-chain and pays the kader the full tariff for each visit. The chain sees the kader, the day, the number of visits and one nullifier per visit, which stops a card from being paid twice in a day. This mode has no audit lottery and no outcome bonus, because both name the patient.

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
| USDC from Arc testnet into a grant's deposit address (Circle CCTP v2) | **Real**, on both testnets, hashes below. `make cctp` burned 5 testnet USDC on Arc, Circle's sandbox attestation service attested the burn, and `grant_receiver` received it on Stellar and forwarded it to grant 1's address. A software card's visit was then paid from it. The donor is a throwaway wallet, and testnet USDC has no value |
| Kader cash-out through an anchor (SEP-10 sign-in, SEP-24 withdrawal) | **Real protocol, simulated payout.** `make offramp` runs it against Stellar's public test anchor, `testanchor.stellar.org`. A card tap pays the kader in Circle's testnet USDC, the kader signs in with SEP-10, headless Chromium fills the anchor's form with fictional bank details, and the kader sends the USDC with the anchor's memo. The anchor reports the withdrawal completed with a test payout in US dollars: no rupiah or dollars move. The donor's testnet USDC is bought with friendbot XLM on the testnet DEX |
| Privacy mode: a kader's batch of visits paid against one RISC Zero proof (`care_batch`) | **Real**, on testnet, hashes below. `make zk` proves three taps on this machine with RISC Zero 3.2.0 and Groth16, with no dev mode and no fake receipts. The verifier contract is Nethermind's, which is not audited, rebuilt with 3.2.0's parameters. Cards simulated: software authenticators. There is no web UI for this mode |
| Per-grant deposit addresses (Protocol 30 muxed contract addresses) | **Real**, on testnet, hashes below. The donor is a throwaway testnet account. The contract keeps one pool: grant totals come from events, not from separate balances |
| Rupiah tariff | **Real contract, self-operated feed.** `fx_oracle` is a SEP-40 contract on testnet. The operator posts the European Central Bank's USD/IDR reference rate, fetched from `api.frankfurter.dev`. No rupiah moves: the rate only sets how much TUSD a visit pays |
| Reading a third-party oracle | **Real.** `make demo` also deploys `care_program` against Reflector's public SEP-40 FX feed on testnet and checks a EUR quote. That feed has no IDR |
| TUSD | **Simulated dollar.** A classic asset issued by a throwaway testnet account, used through its Stellar Asset Contract. Not USDC |
| Program admin as an OpenZeppelin smart account with context rules | **Real**, on testnet, hashes below. The account is the build Smart Account Kit deploys on testnet (stellar-accounts 0.8.0), with the kit's Ed25519 verifier. The enrollment desk rule's function list is this repo's `function_allowlist` policy. Both keys are Ed25519 keys in `.env`; no passkey signs for the admin |
| Auditor and clinician | **Real contract roles, simulated people.** Each is a registered testnet account, but one local console holds the auditor's and clinician's keys (security notes F-11) |
| Patient card in `make demo` | **Simulated.** A software P-256 authenticator in Node that emits the same bytes as a U2F key over NFC |
| Patient card in `make e2e` | **Simulated.** Chrome's virtual authenticator driving the real web UI twice: U2F over NFC on a phone viewport, then CTAP2 over USB on a desktop viewport |
| Test card on the website | **Real transactions, simulated card.** A P-256 key that the visitor's browser makes and keeps in its local storage ([testcard.ts](web/src/testcard.ts)). It signs the same bytes as a FIDO2 card, and the contract checks them in the same way. It proves no physical card: a click sets the user-present flag. The console marks these patients "Test card" |
| NFC card on a real phone | **Not tested on hardware.** No NFC card was available. NFC is covered only by Chrome's virtual NFC authenticator in `make e2e` |
| USB security key (YubiKey) in a desktop browser | **Real, on the current contract**, hashes below. A YubiKey over USB, in Chrome on Windows, enrolled and signed a visit that paid the kader on testnet, and the replay failed on-chain. On the hosted console a visit was drawn for audit, and a second tap of the key released the held share |
| YubiKey over USB-C on an Android phone | **Planned.** Checklist in [docs/hardware-run.md](docs/hardware-run.md) |
| Console and relayer server | **Real code**, a server without login. It binds to 127.0.0.1 unless hosted, and limits requests on a public address ([docs/deploy.md](docs/deploy.md)) |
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
- Optional, for `make zk`: Docker, [RISC Zero's tools](https://dev.risczero.com/api/zkvm/install) (`rzup install cargo-risczero 3.2.0`, `rzup install r0vm 3.2.0`), about 15 GB of disk for the builder and prover images, and 6 GB of free memory plus swap

```bash
make check      # verifies versions and that testnet is reachable on protocol 30
```

### One command

```bash
make demo
```

This installs dependencies, generates fresh keys, funds them with friendbot, deploys TUSD, `fx_oracle`, a fresh `care_program` and its admin smart account, and registers the roles. It then runs 33 checks against testnet with software cards:

- the rupiah quote, and a deliberately wrong rate refused by the cap;
- the kader swap, the paid visit and its held share, and the replay;
- the beacon and the daily limit;
- the audit lottery, a passed audit, an expired audit and a settlement after the window;
- the outcome bonus and its limits;
- caregiver delegation: a stranger's card refused, a visit paid and an audit passed by the caregiver's tap, the replay;
- deposits to two grants' deposit addresses;
- the admin smart account: the enrollment desk key refused for `register_kader` under its own rule and under the default rule, and a rule that stops working once the admin key removes it;
- the Reflector quote;
- a visit whose fee the OpenZeppelin Relayer pays (only after `make relayer`, otherwise one `SKIP`).

It prints transaction hashes and explorer links, writes `deployments/testnet.json` (public values) and `.env` (secrets, gitignored), and exits non-zero if any check fails. It takes about 8 minutes, 2 of them waiting for an audit window. Every run deploys new contracts, so it keeps working after testnet resets. Expected output is in [AGENTS.md](AGENTS.md#expected-output-of-make-demo).

### Tests (no network)

```bash
make test       # contract tests (50 care_program, 5 card_account, 5 patient_account, 4 grant_receiver, 6 function_allowlist, 8 care_batch, 2 fx_oracle, 1 webauthn), 8 tests of the batch statement, TypeScript typecheck, 35 vitest tests
make lint       # cargo fmt --check, clippy -D warnings
```

### Dev mode with a security key

```bash
make setup      # fresh deployment for the web app
make dev        # builds web/, serves console + relayer on http://localhost:8787
make relayer    # optional, before make dev: fees paid by an OpenZeppelin Relayer in Docker
make cctp       # optional: USDC from Arc testnet to a grant's address with Circle CCTP, then a paid visit
make offramp    # optional: a kader cashes out a USDC visit payment at Stellar's test anchor (SEP-24, simulated payout)
make zk         # optional: privacy mode, a batch of visits paid against one RISC Zero proof (about 20 minutes, needs make setup)
```

Plug a USB security key into the same computer, open `http://localhost:8787/#/enroll` in Chrome or Edge, enroll the key, then record a visit. Without a key, choose **Use a test card**. The Payouts tab runs audits and settlements, and the Outcomes tab attests outcomes. On an Android phone with the key in its USB-C port, forward the port over wireless debugging first (`adb reverse tcp:8787 tcp:8787`). Full checklists: [docs/hardware-run.md](docs/hardware-run.md). Check without hardware: keep `make dev` running and run `make e2e`. Hosting the console on a public address: [docs/deploy.md](docs/deploy.md).

## Deployment on testnet

Canonical run of `make demo` on 2026-12-21 (UTC), followed by `make e2e` on the same deployment. `make relayer` was running, so the web app's visits and settlements went out as fee bumps paid by the OpenZeppelin Relayer's account. All hashes were re-checked with the RPC `getTransaction` method. The values are also in [deployments/testnet.json](deployments/testnet.json) until a new `make setup` or `make demo` overwrites that file. Testnet resets may remove these entries. Rerun `make demo` to reproduce.

| Item | Value |
|------|-------|
| `care_program` contract | [`CCXDXR5QIQP6M2JPW7RLF73WEZRGATUNGBF64J4MYKCC3NFVZAGEEZ5J`](https://stellar.expert/explorer/testnet/contract/CCXDXR5QIQP6M2JPW7RLF73WEZRGATUNGBF64J4MYKCC3NFVZAGEEZ5J) |
| `care_program` Wasm hash | `aec88e5a6634bb2f3598238ce80ffe18961703fe7a3e341ecae16f333ddd869b` |
| `fx_oracle` contract | [`CDJI4KT7PB6JUTO32PVI4TC7UZY73C7V3EVOIABNEEBS4VDZEZC67OFO`](https://stellar.expert/explorer/testnet/contract/CDJI4KT7PB6JUTO32PVI4TC7UZY73C7V3EVOIABNEEBS4VDZEZC67OFO) |
| `fx_oracle` Wasm hash | `137bdb43e77701a2b1cbde1a1590a7c1844b24f0a08ff79b759077d447bb99b6` |
| `card_account` Wasm hash (uploaded by setup) | `2e86eecb69b3b948c084eef352c09850b9fd1b0abd71b725cc769d4569cafb23` |
| `patient_account` Wasm hash (uploaded by setup) | `7acd129714deced10798930a7231623bad779458435e0801d2274fc91d307174` |
| Program admin: OpenZeppelin smart account (Smart Account Kit's testnet build, Wasm `c514d35e…`), deployed | [`CBRS4IZQVEBFJDF5LO26NEZX7F6KFYJBU4VGF3A553XP2IYRUMK655X7`](https://stellar.expert/explorer/testnet/contract/CBRS4IZQVEBFJDF5LO26NEZX7F6KFYJBU4VGF3A553XP2IYRUMK655X7), [`bf1eec06…5ef107ad`](https://stellar.expert/explorer/testnet/tx/bf1eec065a1d8e45c0178cbc36a20331a8b44ca9de18ff77ad5b58b85ef107ad) |
| `function_allowlist` policy, deployed | [`CBGYF3Y56FJCDLITBQUC3QA2Y2AEIQHZQXZSFB5FFNGPSBTRNE7MW37A`](https://stellar.expert/explorer/testnet/contract/CBGYF3Y56FJCDLITBQUC3QA2Y2AEIQHZQXZSFB5FFNGPSBTRNE7MW37A), [`4aa87449…ac9c7062`](https://stellar.expert/explorer/testnet/tx/4aa87449968cefbeb0305adff02dc406086a33930dd47e74f2b63a5eac9c7062) |
| `function_allowlist` Wasm hash | `f0d45641f12c1aa287db7f30457b7621bb3bee67fee3d381dfbd1250597331d7` |
| TUSD Stellar Asset Contract | [`CCAQW3BPBHY5DZS36BRVC5R3ZGGIOJ4YDCFBKEBB3FB42U4RPS37TN5I`](https://stellar.expert/explorer/testnet/contract/CCAQW3BPBHY5DZS36BRVC5R3ZGGIOJ4YDCFBKEBB3FB42U4RPS37TN5I) |
| Kader | [`GBZEVKKZH4TS6T42NEC4QV4IT6UC74SRGX6TL4JSVC2MOZ57FFPLXQ22`](https://stellar.expert/explorer/testnet/account/GBZEVKKZH4TS6T42NEC4QV4IT6UC74SRGX6TL4JSVC2MOZ57FFPLXQ22) |
| Auditor | [`GAS6CNEAVR7ZVOXHGUXMXVIJBJ5ZXBSLZZ5VGMIRO3ZL3QNZSKEQRK7K`](https://stellar.expert/explorer/testnet/account/GAS6CNEAVR7ZVOXHGUXMXVIJBJ5ZXBSLZZ5VGMIRO3ZL3QNZSKEQRK7K) |
| Clinician | [`GDAKEHKZF6JOYMIZSDSNCUYAMUOBFRY5LDIBFRYVRMZ5YB6ZPE3HRQYJ`](https://stellar.expert/explorer/testnet/account/GDAKEHKZF6JOYMIZSDSNCUYAMUOBFRY5LDIBFRYVRMZ5YB6ZPE3HRQYJ) |
| Deploy `fx_oracle` | [`ed5b93d5…6bfb7398`](https://stellar.expert/explorer/testnet/tx/ed5b93d5dfdaab41a8c4a28ba067bfdd353ec8b54f821eddbb695e2e6bfb7398) |
| Post USD/IDR rate (1 USD = 18380 IDR, ECB, 2026-12-21) | [`5574b625…63a252b9`](https://stellar.expert/explorer/testnet/tx/5574b6256b89f9da1f79c7bc599c2dff395a3cb940f41b31d1413e8363a252b9) |
| Deploy `care_program` (admin: the smart account) | [`9ae09c5a…25c9eb6a`](https://stellar.expert/explorer/testnet/tx/9ae09c5a945515a4e51287318e700a3592dd6a445d3a361fab3862f125c9eb6a) |
| Enrollment desk rule 1 added by the admin key (`enroll`, `enroll_account`, until ledger 6889736) | [`d29bdd7c…048e3150`](https://stellar.expert/explorer/testnet/tx/d29bdd7cdb974e595a5615cc6f10f8d7f0a50b42177d6ae1f6f02bd2048e3150) |
| Fund program (mint 1000 TUSD) | [`9a9b684c…5a4d5791`](https://stellar.expert/explorer/testnet/tx/9a9b684c901d201e1d8a56d61f0b51a94b2dd1839f8c9ca99c38da515a4d5791) |
| Register kader, auditor, clinician (admin key, default rule) | [`f6270d55…520de00f`](https://stellar.expert/explorer/testnet/tx/f6270d5579dc0c8dee8ef1eb4fa5b1dd1d2d350bd7bb005f68021526520de00f), [`c14a2f28…72fa2357`](https://stellar.expert/explorer/testnet/tx/c14a2f285f451cb123489976a9c662b5e79e08e4402d3bab38e1676372fa2357), [`6cbbac57…a641cbb7`](https://stellar.expert/explorer/testnet/tx/6cbbac57b254b4a1d6a424ed997c47f96c99e1144506919c94ffa048a641cbb7) |
| Post today's beacon | [`84925d35…3943ed8e`](https://stellar.expert/explorer/testnet/tx/84925d359883914061865ac602ea13988c462977882ab396be23073e3943ed8e) |
| Enroll software card (desk key, desk rule) | [`8383aab1…2aa41629`](https://stellar.expert/explorer/testnet/tx/8383aab1d3db475434612be0c506975113390885ce1b5d6bca08c32a2aa41629) |
| **Paid visit** (Rp 50.000 = 2.7203482 TUSD: 1.9042437 paid, 0.8161045 held) | [`185bbecb…8f278a14`](https://stellar.expert/explorer/testnet/tx/185bbecb2313f2438054240cb7989fef5d988714d6bd73b9f2a295288f278a14) |
| **Replay, rejected on-chain** (`NonceUsed`, failed tx) | [`2bcb9242…76452617`](https://stellar.expert/explorer/testnet/tx/2bcb9242715644721aaa78f3a8b2286d99a2ace6d40550811bd82f4376452617) |
| Wrong rate posted (1 USD = 5000 IDR), quote refused with `PriceOutOfBounds`, rate restored | [`5fcfe8f8…fe843eb2`](https://stellar.expert/explorer/testnet/tx/5fcfe8f8870fcf3d26e87984eec5d7dfdb97a2ddac486456d8adc116fe843eb2), [`b0ac707d…01fb6365`](https://stellar.expert/explorer/testnet/tx/b0ac707dded52d42ec42b26852f8b391194859231c92126e34ec0e0501fb6365) |
| Audit lottery: further visits, one per patient, 2 of 4 drawn in total | [`d2b621a8…e8186996`](https://stellar.expert/explorer/testnet/tx/d2b621a8d7830846ffea6ba74788de2c08becea1f7a981d3bb06e2a3e8186996) (not drawn), [`2fa7cc0e…e0cd8819`](https://stellar.expert/explorer/testnet/tx/2fa7cc0e21980b696f0901144b6b6f9379aafb7af270a205f5c68331e0cd8819) (drawn), [`913fce39…50369407`](https://stellar.expert/explorer/testnet/tx/913fce39a8984049d7fa0ca55eccd796e099b451a8fbdfd387b3865350369407) (drawn) |
| **Audit passed** (second tap, held share released) | [`8d36cef2…52b7b2d6`](https://stellar.expert/explorer/testnet/tx/8d36cef2bd3c147804f6859f84169a1414d6c2b7cf4012cbf7a0783352b7b2d6) |
| Audit nobody passed, settled after the window (held share returned to the program) | [`cb78de4e…4414e086`](https://stellar.expert/explorer/testnet/tx/cb78de4e221862bf848315d44cdbad413308b8a1317a0d21f2b203d54414e086) |
| Undrawn visit settled after the window (held share released by the relayer) | [`13d52310…38994b52`](https://stellar.expert/explorer/testnet/tx/13d5231078932e6d1771fe6c51f99d405c86d0ece542a7b3e9b6990538994b52) |
| **Outcome bonus** (Rp 100.000 = 5.4406964 TUSD) | [`2367f57c…3607c378`](https://stellar.expert/explorer/testnet/tx/2367f57c04421ce3bbdc40834e4dfb93ff0f951a076b1008e89396fb3607c378) |
| Caregiver's card account, deployed | [`CACBT5Q3GKV5VOWR5TBTOC7O3DUDF5VBSLVF4DJTZNHA4JGDC6YGDXMI`](https://stellar.expert/explorer/testnet/contract/CACBT5Q3GKV5VOWR5TBTOC7O3DUDF5VBSLVF4DJTZNHA4JGDC6YGDXMI), [`def17e38…935cf4ab`](https://stellar.expert/explorer/testnet/tx/def17e38c73c6e7cbf683ddc81ab91f355aeb435e503944ef14112ee935cf4ab) |
| Patient account (delegates to that card), deployed and enrolled | [`CBZQG66F2APPOWVAQK2257ZIW3SKIK7A6LYKMBQAL7AFUPVHTJBJ5YBV`](https://stellar.expert/explorer/testnet/contract/CBZQG66F2APPOWVAQK2257ZIW3SKIK7A6LYKMBQAL7AFUPVHTJBJ5YBV), [`edb1d396…10c202f8`](https://stellar.expert/explorer/testnet/tx/edb1d3961a553902486e65ff17cb354c53b33da74801000c874b846b10c202f8), [`736ec456…478a57a6`](https://stellar.expert/explorer/testnet/tx/736ec456a76cb52b2fcfb46074adb3e64a953e8cd1336f18ac640ce8478a57a6) |
| **Visit paid on the caregiver's tap** (`record_visit_for`, CAP-71 delegation) | [`f0e79355…9417f50a`](https://stellar.expert/explorer/testnet/tx/f0e793559cdd5d13990acc3f0956fbea28f5f2dd03b046c4c9483f7c9417f50a) |
| Same delegated visit sent again, rejected on-chain (`NonceUsed`, failed tx) | [`6e6094ce…dce03dff`](https://stellar.expert/explorer/testnet/tx/6e6094cedf0527ab9675efd7a1fbb72fde877d9164044245cddbc226dce03dff) |
| A second patient account's visit, drawn for audit; **audit passed on the caregiver's tap** (`pass_audit_for`) | [`9b7c41b3…e0645e3d`](https://stellar.expert/explorer/testnet/tx/9b7c41b31e9551f7db1337fd87cc16ed8294f52870ad889b08a9376ae0645e3d), [`30fc1e4f…86664c39`](https://stellar.expert/explorer/testnet/tx/30fc1e4f04216a76652d3821bd7e2688b2895a58eaca23be8f57689686664c39) |
| **Grant deposits** to muxed contract addresses (6 TUSD to grant 1, 4 TUSD to grant 2) | `WCXDXR…AAEYPA` [`9a96a531…1567b58d`](https://stellar.expert/explorer/testnet/tx/9a96a531a017e84ab8b8f07d4a419f556fd4c7a9ae147a5444f8eec91567b58d), `WCXDXR…AAJJ4A` [`1e32b4ae…2898eb44`](https://stellar.expert/explorer/testnet/tx/1e32b4aeb44f78c85b91958877e57a728ac9fccff936433c3f71d0f32898eb44) |
| A second rule added by the admin key, a patient enrolled under it, the rule removed; its key then refused (`ContextRuleNotFound`) | [`a2f78b99…9c8164f9`](https://stellar.expert/explorer/testnet/tx/a2f78b9962e09661a5417e5bf5f09afc549fdd352049e7e2f8d1acef9c8164f9), [`e1fdddab…9bf411bf`](https://stellar.expert/explorer/testnet/tx/e1fdddab543d31c39ca8eacffa10cac4755de543f3a1903da21204a69bf411bf), [`c3e51ac9…900bc30d`](https://stellar.expert/explorer/testnet/tx/c3e51ac971a85f19f33477fcfea2744e086e5722bd4ecd9425536914900bc30d) |
| **Visit with its fee paid by the OpenZeppelin Relayer** (fee bump; source paid nothing) | [`860a7e85…4bc455e3`](https://stellar.expert/explorer/testnet/tx/860a7e8533ac7506f6a80bc30e6b873f78162f6a3a80a575a6f7a9514bc455e3), fee account [`GB4OJZHT3AOFDTIQ5Y73TDCGICCVVTEINKGVSO4HSNYZDYGJCVC2UO37`](https://stellar.expert/explorer/testnet/account/GB4OJZHT3AOFDTIQ5Y73TDCGICCVVTEINKGVSO4HSNYZDYGJCVC2UO37) |
| Same contract on Reflector's FX feed (3 EUR = 3.2112692 TUSD) | [`CCYUQ5Q7ZZFHPACPD44RYJJDW5AEQL3CLJGNDR2KIZCVM63RGRBQYFRH`](https://stellar.expert/explorer/testnet/contract/CCYUQ5Q7ZZFHPACPD44RYJJDW5AEQL3CLJGNDR2KIZCVM63RGRBQYFRH) |
| Web app, U2F over NFC: enroll, paid visit, replay rejected | [`8de984d2…b9bcc112`](https://stellar.expert/explorer/testnet/tx/8de984d23fe3f4c109ce8a882b9dc698f9f7d47a80c06dd682beab84b9bcc112), [`9c23273d…3f044cc2`](https://stellar.expert/explorer/testnet/tx/9c23273d6bc684a1bd68ea861bcae84f3eae8622db663e76120ce6863f044cc2), [`2430d342…55ab5fbe`](https://stellar.expert/explorer/testnet/tx/2430d3428fa1c54e897deb7af190a9d5b5d6ae37964a058ec829d20455ab5fbe) |
| Web app, U2F over NFC: visit not drawn, held share settled after the window | [`4d9300bf…10a084eb`](https://stellar.expert/explorer/testnet/tx/4d9300bfe25f96ef58436d2c483fc37d026e88573f2faf520553c4e110a084eb) |
| Web app, U2F over NFC: outcome bonus | [`428e8f2d…acf20c12`](https://stellar.expert/explorer/testnet/tx/428e8f2d9cfc731fa437ffe86d6dc0e643ee4d82f7d5b857a6c9c200acf20c12) |
| Web app, CTAP2 over USB: enroll, paid visit, replay rejected | [`ea6a6a28…c14c6c6a`](https://stellar.expert/explorer/testnet/tx/ea6a6a2883665e644a44917c154fcf8b995bda3f7d89204a2b521481c14c6c6a), [`d5bc0fb9…ff8818bd`](https://stellar.expert/explorer/testnet/tx/d5bc0fb96c52ed2187f407ebce3a30512f303e236ff8c1916bf2ddcfff8818bd), [`a86ac666…7167a13a`](https://stellar.expert/explorer/testnet/tx/a86ac66649d2de2447bd04fd18597447883c6088369565f5a20c2eb57167a13a) |
| Web app, CTAP2 over USB: visit not drawn, held share settled after the window | [`2bc3f7a7…39d47add`](https://stellar.expert/explorer/testnet/tx/2bc3f7a74d51af853ba544d8e16daac2dcbc4bd1e9ab45b32917cc9e39d47add) |
| Web app, CTAP2 over USB: outcome bonus | [`c5c14894…e13849c4`](https://stellar.expert/explorer/testnet/tx/c5c148949ff87ec5f9386577b312f62a9d8a53422fb5f53c77eb2005e13849c4) |
| Web app, caregiver card over USB: enroll, paid visit, replay rejected | [`8a9ce177…bad6bdc7`](https://stellar.expert/explorer/testnet/tx/8a9ce1770c369e33db8ecde44c71c4dae0e040b19e9d323e229e09a2bad6bdc7), [`739c0c94…b93f5249`](https://stellar.expert/explorer/testnet/tx/739c0c946b7e33884590a1d7e7abe225307281d0cf4ddb310531cb80b93f5249), [`b4eac2c2…42bdb702`](https://stellar.expert/explorer/testnet/tx/b4eac2c267d8efcb396a494aaf603c3ff77a188fe2a070bf6169c69842bdb702) |

Network fees charged on this deployment, paid by the relayer, the OpenZeppelin Relayer's account (fee bumps) or the role that signs:

| Call | Fee (stroops) | XLM |
|------|---------------|-----|
| `record_visit` (paid visit) | 3,087,392 | 0.309 |
| `record_visit` replay (failed) | 17,369 | 0.002 |
| `record_visit_for` (paid visit on a caregiver's tap) | 3,096,342 | 0.310 |
| `pass_audit` | 30,400 | 0.003 |
| `pass_audit_for` (caregiver's tap and auditor) | 38,932 | 0.004 |
| `settle` (released) | 25,538 | 0.003 |
| `settle` (audit failed) | 20,834 | 0.002 |
| `attest_outcome` | 2,029,240 | 0.203 |
| `post_beacon` | 22,557 | 0.002 |
| `fx_oracle.set_price` | 722,134 | 0.072 |
| `enroll` (desk key through the admin smart account) | 7,040,696 | 0.704 |
| Deploy a `card_account` | 5,757,750 | 0.576 |
| Deploy a `patient_account` | 5,760,763 | 0.576 |
| `enroll_account` (desk key through the admin smart account) | 2,642,791 | 0.264 |
| `register_kader` (admin key through the admin smart account) | 2,088,056 | 0.209 |
| Deploy the admin smart account | 814,129 | 0.081 |
| `add_context_rule` with the `function_allowlist` policy | 5,470,234 | 0.547 |
| TUSD transfer to a grant's deposit address | 6,718 | 0.001 |
| Fee bump of a paid visit, paid by the OpenZeppelin Relayer | 3,091,504 | 0.309 |

### Hosted console

[proofofcare.fly.dev](https://proofofcare.fly.dev/#/visit) runs this repository's server on Fly. Cards are bound to the site's host name, so it has its own contracts and records: `care_program` [`CCOEMEXEAZQ3OVSQF7VZUIOYEK5YOGQEJIMFNUROZ24BBPJIBZGTBIMD`](https://stellar.expert/explorer/testnet/contract/CCOEMEXEAZQ3OVSQF7VZUIOYEK5YOGQEJIMFNUROZ24BBPJIBZGTBIMD), with the same policy and Wasm as above, and the values in [deployments/hosted.json](deployments/hosted.json). It has no login, anyone can play every role, and it limits requests. Its relayer account pays the fees directly, without the OpenZeppelin Relayer. How it is set up: [docs/deploy.md](docs/deploy.md).

### Kader cash-out at the test anchor

Run of `make offramp` on 2026-12-21 (UTC) against the deployment above, with the same kader. Values in [deployments/offramp-testnet.json](deployments/offramp-testnet.json). The anchor's payout to a bank is simulated by the anchor.

| Item | Value |
|------|-------|
| `care_program` paid in Circle's testnet USDC | [`CBTIRWNMDE6PRKV4QUXDGOTWYZUYAFWJPK3MCTLN427URXR4ENCRBNPK`](https://stellar.expert/explorer/testnet/contract/CBTIRWNMDE6PRKV4QUXDGOTWYZUYAFWJPK3MCTLN427URXR4ENCRBNPK), [`27a2aeb2…a7f6afb3`](https://stellar.expert/explorer/testnet/tx/27a2aeb2916f4365ae6d464f608b74a7aa0a69f8a11d2ee526abbb11a7f6afb3) |
| Throwaway donor buys 5 USDC with XLM on the testnet DEX | [`GAGNJIJXKS4NW374XPAGHANIDBMRG5QYV4G2BHJV5NEZBMAUS2ONPQUJ`](https://stellar.expert/explorer/testnet/account/GAGNJIJXKS4NW374XPAGHANIDBMRG5QYV4G2BHJV5NEZBMAUS2ONPQUJ), [`4315ccb0…7d915fab`](https://stellar.expert/explorer/testnet/tx/4315ccb0495183d0b5a77bbed51628d18e400dbb6420f1716cff3aea7d915fab) |
| 5 USDC to grant 1's deposit address | `WBTIRW…AAEMO6`, [`e5152097…7cd0ebc7`](https://stellar.expert/explorer/testnet/tx/e5152097a224f15bafde311d20c9a1e3a092c43a31b417cd08c04b927cd0ebc7) |
| Software card enrolled; **visit paid in USDC** (1.9042437 USDC to the kader) | [`8d2fb34d…3e0b36ca`](https://stellar.expert/explorer/testnet/tx/8d2fb34db4c9300fc8d7921c2076426de949b023f7773a265fb065013e0b36ca), [`378b93a0…d698bad2`](https://stellar.expert/explorer/testnet/tx/378b93a02d7a9e11a552dee712d0ab3f12498a39556d6ec5d630411dd698bad2) |
| **Kader pays the anchor** 1.9 USDC with its memo (payment rounded down to cents) | [`224d75a2…a46d0ab1`](https://stellar.expert/explorer/testnet/tx/224d75a203934de5174189b8025d233eccb18d6df9788703f3e77091a46d0ab1) to [`GBN4NNCDGJO4XW4KQU3CBIESUJWFVBUZPOKUZHT7W7WRB7CWOA7BXVQF`](https://stellar.expert/explorer/testnet/account/GBN4NNCDGJO4XW4KQU3CBIESUJWFVBUZPOKUZHT7W7WRB7CWOA7BXVQF) |
| Anchor's SEP-24 transaction | `4d29b920-4c50-447e-80ba-a113bf9d1c8f`: `completed`, 1.8 USD out (simulated), fee 0.1 USDC |

### USDC from Arc testnet to a grant (Circle CCTP v2)

Run of `make cctp` on 2026-12-22 (UTC), with the same kader and `fx_oracle` as the deployment above. Values in [deployments/cctp-testnet.json](deployments/cctp-testnet.json). The donor is a throwaway Arc testnet wallet with USDC from Circle's faucet. The card is a software authenticator.

| Item | Value |
|------|-------|
| `care_program` paid in Circle's testnet USDC | [`CAUYXTXZGBFELJHDS47ANK7OBURT4XEPCRW5WPQROCFO66T4IXQHGSMK`](https://stellar.expert/explorer/testnet/contract/CAUYXTXZGBFELJHDS47ANK7OBURT4XEPCRW5WPQROCFO66T4IXQHGSMK), [`ee2662f3…a0c9b56d`](https://stellar.expert/explorer/testnet/tx/ee2662f339b9c71dc715a2d0f47d9896fd27b9d3f4a2cd80f677f2a2a0c9b56d) |
| `grant_receiver` | [`CDP6CSHMRSFTKUG7Z6RODDIPJQ57C6NNLJ4MFTA4OVC6XS6YO7YEVTIK`](https://stellar.expert/explorer/testnet/contract/CDP6CSHMRSFTKUG7Z6RODDIPJQ57C6NNLJ4MFTA4OVC6XS6YO7YEVTIK), [`bfaa4e7a…f5e1e21c`](https://stellar.expert/explorer/testnet/tx/bfaa4e7a56c59dbc9aded9324d13a40984447b66cf5f530a090f0906f5e1e21c) |
| Donor approves and **burns 5 USDC on Arc**, naming grant 1's address `WAUYXT…AAFJR6` | [`0x41f14545…0d76040e`](https://testnet.arcscan.app/tx/0x41f1454572da1fb2645c95b4a83c274e6cf486ea6ee6b33f1d8643e70d76040e), [`0x2a7d808b…81824889`](https://testnet.arcscan.app/tx/0x2a7d808b8cc5646310b26516ab40cd71ba0a9606e75464c704ef355781824889) |
| **USDC received on Stellar** after Circle's attestation: 5 USDC to the program, tagged with grant 1 | [`70bb29d2…9f7c2026`](https://stellar.expert/explorer/testnet/tx/70bb29d2cb37888f9a1495ffb92d030c1c012739469cd5497656d9c69f7c2026) |
| Software card enrolled; **visit paid from the bridged USDC** (1.9042437 USDC to the kader) | [`ef0bc8f1…32f50f2f`](https://stellar.expert/explorer/testnet/tx/ef0bc8f167d95b7f3b1395fa2013908bbc5a0483f569b9c26d60d39232f50f2f), [`8c5292bf…24077a78`](https://stellar.expert/explorer/testnet/tx/8c5292bf3863258224b8e003302f43aa3fd4c87a3614a0cf78594ac824077a78) |

Circle charged no fee for this burn. The receive cost 118,712,268 stroops (11.9 XLM) in network fees, of which 118,690,053 were rent for the on-chain data the call touches.

### Privacy mode: a batch paid against one proof

Run of `make zk` on 2026-12-21 (UTC) against the deployment above, with the same kader. Values, with the proof itself, in [deployments/zk-testnet.json](deployments/zk-testnet.json). The cards are software authenticators.

| Item | Value |
|------|-------|
| RISC Zero Groth16 verifier (Nethermind's contract, 3.2.0 parameters, selector `0x2f34b762`) | [`CAUZ67AWA32I7W44WW5ATHVS344LBCLTAXE6PBUT6ZUBL5W4IDYGW4CX`](https://stellar.expert/explorer/testnet/contract/CAUZ67AWA32I7W44WW5ATHVS344LBCLTAXE6PBUT6ZUBL5W4IDYGW4CX), [`cf028076…243a481c`](https://stellar.expert/explorer/testnet/tx/cf028076fdfc2b929c42bcea58daec87109979869bb25bca70b02136243a481c) |
| `care_batch`, tied to the `care_program` above | [`CCRXJQWBAUOVHEE6NO5TRTNZ25LCJVXCQNBMWMX2325HXU6ZU5UXEISZ`](https://stellar.expert/explorer/testnet/contract/CCRXJQWBAUOVHEE6NO5TRTNZ25LCJVXCQNBMWMX2325HXU6ZU5UXEISZ), [`64dc2c20…3bf75c3d`](https://stellar.expert/explorer/testnet/tx/64dc2c20a434112d029e565241f9a6fdcd99313fce01b678bae9e5843bf75c3d) |
| Guest program it trusts (image ID) | `87620b4e59f5ef43cd3e2c36a611651556ffeeb282fed97f09bbf2d5b2d6942f` |
| 100 TUSD to `care_batch` | [`1da89df0…82d2df59`](https://stellar.expert/explorer/testnet/tx/1da89df08e6663d8f800d50bd6df07cbedcabeacf5ccacafced62c8682d2df59) |
| Root of a tree of 5 cards, published by the admin smart account | [`59973f49…9a3853e1`](https://stellar.expert/explorer/testnet/tx/59973f49f8b52dd735099c08b8d80dffc474445d6df013f2281a26389a3853e1) |
| **Batch of 3 visits paid** (8.1610446 TUSD to the kader, network fee 82,256 stroops) | [`54132e07…e5bc4556`](https://stellar.expert/explorer/testnet/tx/54132e074035e6d027f09ccc174fc3109ebefae3c49941c2437351d4e5bc4556) |
| Root revoked | [`6df1a968…2fd49cb4`](https://stellar.expert/explorer/testnet/tx/6df1a96848e35d9aa1847efad998609906877ce02ed707b1b72a86402fd49cb4) |
| Proving, on 8 CPU threads with a 6 GB limit | 1,114,112 cycles; STARK 665 s, Groth16 261 s; 260 bytes |

One batch of three visits cost 82,256 stroops in network fees. One visit in the public mode cost 3,087,392 (table above), of which 3,068,206 were rent for the data it stores, including a payout record kept for 30 days. A batch stores only its nullifiers, in temporary storage: 56,996 stroops of rent.

### Real hardware runs

Checklists in [docs/hardware-run.md](docs/hardware-run.md). The same YubiKey made the three desktop runs. The first used the first version of the contract, which paid a flat 3 TUSD per visit, before the beacon, audits and rupiah tariff. The second, on 2026-12-22 (UTC), used the deployment above. The third, on the same day, used the hosted console and its own deployment of the current contract. Its visit was drawn for audit, and a second touch of the key passed it.

| Item | Desktop, first contract version | Desktop, current contract | Desktop, hosted console | Android phone, USB-C |
| ------ | ------ | ------ | ------ | ------ |
| Browser | Chrome on Windows, `http://localhost:8787` (also tried in Edge) | Chrome on Windows, `http://localhost:8787` | Chrome on Windows, `https://proofofcare.fly.dev` | _pending_ |
| `care_program` contract | [`CACIBNRP…AOOTOS`](https://stellar.expert/explorer/testnet/contract/CACIBNRP46FCPXGXTAB2M2TUPYHLPCP34KU373VWLNR3RQYS74AOOTOS) | [`CCXDXR5Q…GEEZ5J`](https://stellar.expert/explorer/testnet/contract/CCXDXR5QIQP6M2JPW7RLF73WEZRGATUNGBF64J4MYKCC3NFVZAGEEZ5J) | [`CCOEMEXE…GTBIMD`](https://stellar.expert/explorer/testnet/contract/CCOEMEXEAZQ3OVSQF7VZUIOYEK5YOGQEJIMFNUROZ24BBPJIBZGTBIMD) | _pending_ |
| Enroll | [`b694ba16…35761a75`](https://stellar.expert/explorer/testnet/tx/b694ba163cda881272dca1fc89e8f01a8537847a549fadc9f4238c9b35761a75) | [`91dc0d1a…706f26f2`](https://stellar.expert/explorer/testnet/tx/91dc0d1a99c31de2a8d28b4ba6902ebc8baf7d1b65329a3c0f9a358e706f26f2) | [`17ca4d15…eed9e9d8`](https://stellar.expert/explorer/testnet/tx/17ca4d154c1de0a62b7dc22f536828725ebddbeac3707ffd81bfeb43eed9e9d8) | _pending_ |
| Paid visit | [`3b273183…3f16c790`](https://stellar.expert/explorer/testnet/tx/3b27318300d9584e6f99abe48d748f551481d2197a10ced770da8b8b3f16c790) (3 TUSD) | [`1502cbb9…23402903`](https://stellar.expert/explorer/testnet/tx/1502cbb9711dae3012524cc0e05762d7ff904759e0422d5d3f8b516f23402903) (1.9042437 TUSD at once, 0.8161045 held; not drawn for audit) | [`e7ca0a0c…e59f97a4`](https://stellar.expert/explorer/testnet/tx/e7ca0a0c6ee9588968b316c73930145e1ea27309bd7d3e57f486273de59f97a4) (1.9042437 TUSD at once, 0.8161045 held; drawn for audit) | _pending_ |
| Replay rejected | [`d71dbb6f…0a3c409d`](https://stellar.expert/explorer/testnet/tx/d71dbb6f421b70694db4c6a503f9eee4fbd4847c23402f1c9f6870cf0a3c409d) (`NonceUsed`) | [`be3147a8…bae3c5a3`](https://stellar.expert/explorer/testnet/tx/be3147a8c7649b312a36bb87e4ce8017552b158e0c2ea1710a906891bae3c5a3) (`NonceUsed`) | not repeated | _pending_ |
| Second tap for an audit | not in this version | not drawn | [`595d72ef…b0373c48`](https://stellar.expert/explorer/testnet/tx/595d72efa2d59978adc9fb8c593085c598e92dc0589966955669324db0373c48) (35 s after the visit; 0.8161045 TUSD released to the kader) | _pending_ |
| Video | _pending_ | _pending_ | _pending_ | _pending_ |

In every run the signed authenticatorData shows user present and no user verification. The visits of the first two runs carry signature counter 7. In the third the visit carries 9 and the audit tap 12, and both signatures verify against the enrolled key. Each enrollment is a new credential, and this key does not keep one count across them. The contract requires a credential's counter to increase between taps. Three taps of one further credential gave 6, 10 and 18: the first is a [paid visit](https://stellar.expert/explorer/testnet/tx/49e3c043a74bbda2d461d2b1119d796e031e4c4a01632e377b96fbfc05d1fcbd) on the current contract, the other two were made on a local test page and checked there. That visit was drawn for audit, and no audit tap was made within the 120 seconds.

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
| The console's admin key used for more than enrollment | The program's admin is a smart account. The console's key signs only under the enrollment desk rule, whose `function_allowlist` policy allows `enroll` and `enroll_account` (`FunctionNotAllowed`), and which expires. The default rule refuses it (`UnvalidatedContext`). Checked on testnet by `make demo` |
| Privacy mode: a made-up batch, or someone else's proof | The proof must verify for the guest's image ID and this exact kader, root, day, beacon and nullifiers (`InvalidProof`) |
| Privacy mode: the same card paid twice in a day | One nullifier per card, contract and day (`NullifierUsed`), checked by the guest inside a batch and by the contract across batches |
| Privacy mode: proofs forged with a flawed RISC Zero release | The verifier is built with the parameters of 3.2.0, the first release without the known forgeries, and `make zk` checks its selector (security notes R-05) |

**Residual risk:** a tap proves the card was present, not that care happened. The audit only works if the auditor sees the patient hold the card, and the operator, auditors and clinicians are trusted roles (security notes F-01, F-13 to F-15). For a patient enrolled through a caregiver, the caregiver's tap stands in for the patient's, and the admin can change that patient's caregivers (F-17, F-18). Privacy mode gives up the audit lottery and trusts the card tree the admin publishes (F-23). Card and role revocation and a donor-controlled sweep are on the roadmap (F-02, F-03).

## Privacy

- No health data, names or ID numbers go on-chain. The contract stores a random 32-byte patient handle, the card's public key and credential ID, a counter, payout records, per-kader visit counts and registered role addresses.
- A WebAuthn key is generated per site, so the card's public key here does not link to its use on other sites.
- For a patient enrolled through a caregiver, the handle is also linked on-chain to the patient's account and the caregiver's card account.
- The link from handle to person exists only at the puskesmas. In this demo that is `app/data/patients.json`, which is gitignored and holds only fictional labels.
- Limits: visit events and transactions publicly link a handle to a kader, a service code and timestamps, and an outcome attestation reveals that a handle finished TB treatment. Membership in a TB program is sensitive. Handle rotation is designed, not built (security notes F-04).
- Privacy mode (`care_batch`) puts no handle, card key, signature or service code on-chain. Still visible: the kader, the day, how many visits were paid, and one nullifier per visit that cannot be linked to a card without the program's secret salt. Whoever runs the prover does see the cards and taps.

## Why Stellar

- **On-chain WebAuthn.** Soroban has a native secp256r1 verification host function, so the contract checks the card's signature itself instead of trusting a server. A visit, with its signature check, price conversion, audit draw and token transfer, fits in one transaction (fees above).
- **Oracles as contracts.** SEP-40 gives one interface for price feeds. The same `care_program` reads this repo's USD/IDR feed or Reflector's FX feed without changes.
- **Dollar assets and an anchor network.** The Stellar Asset Contract exposes classic assets such as USDC to contracts, and Stellar's anchor network is the route for a payout in local currency. The SEP-10 and SEP-24 withdrawal runs against Stellar's test anchor; a rupiah partner is designed.
- **Fee sponsorship by design.** `record_visit` and `settle` need no account signature, so any relayer can pay the fee. Neither the kader nor the patient needs XLM. With `make relayer`, an OpenZeppelin Relayer wraps each transaction in a fee bump and pays from its own account, so the account that signs the transaction spends nothing.
- **Custom accounts and delegated authorization.** A contract can be an account with its own `__check_auth`, and since Protocol 27 (CAP-71) an account can delegate to other accounts. Here a FIDO2 card is an account, and a patient's account delegates to a caregiver's card, without new keys for anyone and without XLM on either account.
- **Smart accounts with context rules.** OpenZeppelin's smart account, as deployed by Smart Account Kit, gives one address several rules, each with its own signers, scope, expiry and policies. Here the program's admin is such an account. The console's key can only enroll patients, through a rule this repo's policy contract limits to two functions.
- **Muxed contract addresses (Protocol 30).** One contract can hand out a deposit address per grant, and any wallet can pay it with a normal transfer. The grant ID travels in the token's event, with no extra contract code.
- **Zero-knowledge proofs in a contract.** Soroban's BN254 host functions make a Groth16 check affordable inside an ordinary transaction. `care_batch` uses them, through a RISC Zero verifier contract, to pay for visits it never sees.
- **Contract features used here:** constructors (`__constructor`), typed `#[contracterror]` codes, `#[contractevent]` events, the ledger PRNG, persistent storage with TTL extension, temporary storage for daily entries.

## Prior art

- **Simprints:** biometric verification of beneficiaries in health programs.
- **M-TIBA:** donor-funded health wallets.
- **99DOTS:** adherence reporting by phone calls, with health-worker confirmations.
- **Stellar Aid Assist** ([stellar.org/aidassist](https://stellar.org/aidassist)): disbursing aid to people on Stellar.

Positioning: Aid Assist pays people. Proof of Care pays for care, and the patient's own signature triggers the payment.

## Designed, not built

This does not exist in code yet. It is part of the product design around the flow above.

- A rupiah payout through a licensed partner anchor. The anchor flow itself runs against Stellar's test anchor (`make offramp`). Crypto cannot be used as payment in Indonesia ([Warta Ekonomi, on OJK](https://wartaekonomi.co.id/read585866/ojk-tegaskan-kripto-tak-bisa-jadi-alat-pembayaran-di-indonesia)), so production would keep USDC in donor escrow and pay kader in rupiah through a licensed partner.

## Field notes

Conversations with a TB program holder, TB kader and puskesmas TB staff. Roles only: no names, no patient data.

- **How kader are paid today:** a flat amount per month. A visit is evidenced only by a signature and a photo.
- **What a verified tap changes:** payment can follow each visit as soon as proof of care is established, instead of a flat monthly amount.
- **Reaction to the card or key tap:** the concept was not yet fully clear to them, but they considered the patient's tap better evidence than a photo and a signature alone.

## Roadmap

1. Hardware runs: Android over USB-C, then an NFC card once one is available.
2. The remaining designed item above.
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
| `contracts/function_allowlist/` | A context-rule policy for OpenZeppelin smart accounts: the rule's signers may call only listed functions. Built on soroban-sdk 28, as stellar-accounts 0.8.0 requires. Has its own tests |
| `contracts/care_batch/` | Privacy mode: verifies a RISC Zero proof of a kader's batch of visits and pays it, and its tests |
| `zk/` | The batch proof, a separate Cargo workspace: `core/` (the statement, with tests), `methods/` (the zkVM guest), `host/` (the prover, `zk-prove`), `verifier/parameters.json` (RISC Zero 3.2.0's verifier parameters), `bin/docker` (memory limit for the Groth16 step) |
| `contracts/fx_oracle/` | SEP-40 USD/IDR price feed written by the operator, and its tests |
| `app/src/` | `server.ts` (console + relayer), `webauthn.ts` (DER, SPKI, base64url, software authenticator), `stellar.ts` (RPC, clients, error and event decoding), `program.ts` (policy, rupiah helpers), `operator.ts` and `fx.ts` (beacon and rate upkeep), `delegation.ts` (account deployment and delegated calls), `grants.ts` (grant deposit addresses and totals), `ozrelayer.ts` (OpenZeppelin Relayer client), `cctp.ts` (Arc burn, attestation, Stellar receive), `smartaccount.ts` (the admin smart account: deploy, rules, calls signed under a rule), `anchor.ts` (SEP-1, SEP-10 and SEP-24 withdrawal), `zk.ts` (privacy mode: card tree, challenge, nullifiers, running the prover) |
| `app/scripts/` | `check.ts`, `setup.ts`, `demo.ts`, `relayer.ts`, `cctp.ts`, `offramp.ts`, `zk.ts` |
| `app/test/` | vitest tests for `webauthn.ts`, `program.ts`, `grants.ts`, `cctp.ts` and `zk.ts` |
| `relayer/` | Docker Compose and config for the optional OpenZeppelin Relayer |
| `web/` | Vite + TypeScript mobile web app, and `e2e/` virtual-authenticator test |
| `deployments/testnet.json` | Public IDs and transaction hashes of the latest run (no secrets) |
| `deployments/cctp-testnet.json` | Public IDs and hashes of the latest `make cctp` run (no secrets) |
| `deployments/offramp-testnet.json` | Public IDs, hashes and the anchor's transaction ID of the latest `make offramp` run (no secrets, no anchor token) |
| `deployments/zk-testnet.json` | Public IDs, hashes and the proof of the latest `make zk` run (no secrets, no card keys or salts) |
| `docs/` | Hardware run checklist, hosting, security notes, screenshots |
| `Dockerfile`, `fly.toml` | The console on a public address |

## Builder

A medical doctor in primary care in South Kalimantan, Indonesia, who is also a smart contract security auditor.

## License

[MIT](LICENSE)
