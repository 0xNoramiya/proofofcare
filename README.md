# Proof of Care

A patient taps a card to sign a home visit. A smart contract on **Stellar testnet** checks the signature and pays the community health worker from a grant pool. The patient needs no phone or wallet.

**[Try a visit](https://proofofcare.fly.dev/#/demo)** · [Watch the film](https://youtu.be/UJ5q5I1gYNE) · [Console](https://proofofcare.fly.dev/#/enroll) · [Receipts](docs/evidence.md) · [Developer guide](docs/README.md)

[![Proof of Care. A visit made. A worker paid. An illustration of a patient tapping a card against a health worker’s phone. Stellar testnet prototype.](web/public/art/share.jpg)](https://proofofcare.fly.dev/#/demo)

**No hardware needed for the demo.** Your browser creates a software card and sends real testnet transactions. The public console has no login.

The [three-minute film](https://youtu.be/UJ5q5I1gYNE) tells a fictional, illustrated story. Its pictures, voice and music are AI-generated. Its app screens and transactions are real testnet records from 22 December 2026.

## Follow a visit

In Indonesia, community health workers known as *kader* support people through tuberculosis treatment. A photo and a handwritten signature can be hard for a grant holder to verify. Proof of Care lets anyone check that **an enrolled key signed a specific visit**. A signature cannot establish who held the card or what care took place.

1. **Sign.** A patient’s FIDO2 card or a caregiver’s key signs a WebAuthn challenge for this worker, visit and day. The program pays at most once per patient handle per UTC day.
2. **Pay.** The [Soroban contract](docs/architecture.md) converts Rp 50,000 to test dollars (TUSD) at a rate the operator posts. It pays 70% immediately and holds 30%. Choose **Try the same signature** in the demo to see the duplicate rejected.
3. **Review.** Each visit has a 50% chance of an audit. For selected visits, an auditor has two minutes to collect a second tap and release the hold. After the deadline, anyone can settle. Unaudited visits pay the rest to the worker. Missed audits return it to the pool.

```mermaid
flowchart LR
    C["Patient's card or key"] -->|signs worker, visit and day| S["Worker's browser and console server"]
    S -->|record_visit| P["care_program (Soroban)"]
    O["fx_oracle: USD/IDR rate"] --> P
    P -->|70% now| W["Worker"]
    P -->|30% held| A{"Selected for audit?"}
    A -->|no, after the window| W
    A -->|yes, second tap| W
    A -->|yes, missed or failed| G["Back to the grant pool"]
```

The [architecture notes](docs/architecture.md) show each call, the order of the checks and the settlement rules.

<p align="center">
  <a href="docs/screenshots/visit.png"><img src="docs/screenshots/visit.png" width="30%" alt="A worker selects Patient F for a TB support visit at Rp 50,000"></a>
  <a href="docs/screenshots/paid.png"><img src="docs/screenshots/paid.png" width="30%" alt="The receipt shows 1.8990775 TUSD paid, 0.8138904 held and an audit due"></a>
  <a href="docs/screenshots/payouts.png"><img src="docs/screenshots/payouts.png" width="30%" alt="After a second tap, the audit passes and the worker receives 0.8138904 TUSD"></a>
</p>

These [console screenshots and receipts](docs/evidence.md#console-walkthrough) come from a testnet run with Chrome’s virtual NFC authenticator.

## What is real, simulated or designed

| Part | Status |
| --- | --- |
| Signature check, payment, replay rejection, daily limit, audits, settlement and outcome bonus | **Real** contract calls on Stellar testnet |
| USB security key | **Real.** A YubiKey signed visits on Windows and Android, and an audit on Windows |
| NFC card | **Not tested on hardware.** Covered by Chrome’s virtual NFC authenticator |
| Test card on the website | **Real transactions, simulated card.** The browser makes and keeps the key, so it proves no physical card |
| Caregiver delegation | **Real** on testnet. The caregiver’s key was software or a virtual USB key |
| Admin smart account, grant deposit addresses, sponsored fees | **Real** on testnet. Deposits share one pool. Fee sponsorship is an optional local service |
| Card revocation, staff removal, return of unspent funds | **Real** on testnet, run from scripts. The console has no buttons for them |
| Private batch | **Real** RISC Zero proof, verified on testnet. Software cards, run from a script |
| USDC from Arc | **Real** Circle CCTP transfer between two testnets |
| Withdrawal through an anchor | **Real protocol, simulated payout.** Uses Stellar’s test anchor |
| TUSD | **Simulated dollar.** A test asset issued during setup |
| Rupiah rate | **Real contract, self-operated feed.** The operator posts the ECB reference rate |
| Auditor and clinician | **Real contract roles, simulated people.** The console holds their keys |
| Rupiah payout and everything else under [Roadmap](#roadmap-designed-not-built) | **Designed only.** No code in this repository |

## Deployment on testnet

**Contracts:** `care_program` for [local runs](https://stellar.expert/explorer/testnet/contract/CCIPLBC3V6MZ7TTL4VBA6KDPAPQBVI43QE5YRPU54OY4QX64IQHEGTXR) and for the [hosted console](https://stellar.expert/explorer/testnet/contract/CBT7F3CCEI5TOP6ZHDA3L53SZQQRQDG4Z3EJY5DHOASHVXGA65LUAH2O). [All contract IDs and roles](docs/evidence.md#programs-and-roles).

| What ran | Evidence |
| --- | --- |
| A USB YubiKey signed visits on Windows and Android. A second touch passed an audit on Windows. | [Desktop](https://stellar.expert/explorer/testnet/tx/1502cbb9711dae3012524cc0e05762d7ff904759e0422d5d3f8b516f23402903) · [Android](https://stellar.expert/explorer/testnet/tx/993eece478810c3231c44060335b24dc50072c0151a1fe0a5584a85d9dc8210b) · [Rejected replay](https://stellar.expert/explorer/testnet/tx/be3147a8c7649b312a36bb87e4ce8017552b158e0c2ea1710a906891bae3c5a3) · [Audit](https://stellar.expert/explorer/testnet/tx/595d72efa2d59978adc9fb8c593085c598e92dc0589966955669324db0373c48) |
| A caregiver’s software key authorized a visit. A clinician triggered a bonus for a separate, directly enrolled patient. | [Caregiver](docs/evidence.md#caregiver-delegation) · [Visit and bonus](docs/evidence.md#visit-and-audit) |
| A RISC Zero proof let the contract pay for three software card taps without publishing patient handles. | [Batch proof](docs/evidence.md#private-batch) |
| Separate scripts bridged test USDC from Arc and withdrew test USDC through a Stellar anchor. The bank payout was simulated. | [Bridge](docs/evidence.md#usdc-from-arc) · [Withdrawal](docs/evidence.md#anchor-withdrawal) |

## Run locally

Use Node.js 22.12+, [rustup](https://rustup.rs/), [Stellar CLI 30.0.1+](https://developers.stellar.org/docs/tools/cli/install-cli) and Make from the repository root. For a browser test without Stellar, use the [local web suite](docs/README.md#browser-tests).

**Both `make setup` and `make demo` deploy fresh contracts**, replace keys in `.env` and rewrite [the local testnet record](deployments/testnet.json).

```sh
rustup toolchain install
make check
make setup
make dev
```

Open [the local demo](http://localhost:8787/#/demo). For a headless run, `make demo` includes setup. After redeploying, restart the server and enroll again.

[Tests and npm commands](docs/README.md) · [Hardware walkthrough](docs/hardware-run.md) · [Hosting](docs/deploy.md) · [All receipts and fees](docs/evidence.md)

## Why Stellar

- **The contract checks the card itself.** Soroban verifies P-256 signatures natively. The signature check, price conversion, audit draw and token transfer fit in [one transaction](docs/evidence.md#network-fees).
- **Nobody at the visit needs XLM.** The card’s signature authorizes the payment, so any account can submit it and pay the fee. An [OpenZeppelin Relayer](docs/evidence.md#grants-and-fees) can sponsor it.
- **A card can be an account.** Custom accounts and delegated authorization (CAP-71) let a caregiver’s key act for a patient, limited to visits and audits. [How delegation works](docs/architecture.md#who-can-authorize-a-call).
- **Admin power can be split.** An OpenZeppelin smart account gives the enrollment desk a key that can only enroll, and only until it expires.
- **Each grant gets its own deposit address.** Muxed contract addresses (Protocol 30) carry the grant ID in an ordinary token transfer.
- **Payments can stay private.** Soroban’s BN254 functions let `care_batch` check a zero-knowledge proof and pay for visits without seeing the patients.
- **Prices come through a standard interface.** SEP-40 lets the same contract read this project’s rupiah feed or [Reflector’s feed](docs/evidence.md#programs-and-roles).
- **Money can get in and out.** Circle’s CCTP brings USDC from other chains, and SEP-10 and SEP-24 anchors are the route to local currency.

## Threat model

**Built and tested.** Names in code are the contract’s errors.

| Attack | What stops it |
| --- | --- |
| Forge a visit | The contract verifies the signature against the enrolled public key |
| Submit a signed visit twice | The visit’s payout record marks it as used (`NonceUsed`) |
| Redirect the payment to another worker | The worker’s address is part of what the card signs (`BadClientData`) |
| Collect signatures ahead of time | Each visit needs that day’s random beacon (`BadBeacon`) |
| Tap a kept card repeatedly | One paid visit per patient handle per day (`DailyLimit`). Random audits need another tap |
| Retry until a visit escapes the audit | Calling contracts cannot see the draw, and both results cost the same to run |
| Post a bad exchange rate | Old prices and payments above the cap are refused (`StalePrice`, `PriceOutOfBounds`) |
| Use the enrollment key for other admin calls | The desk’s policy allows only enrollment (`FunctionNotAllowed`) |
| Use a lost card, or stay on the payroll after leaving | The program holder revokes the card or removes the worker (`PatientNotEnrolled`, `KaderNotRegistered`) |
| Withdraw donor funds early | Only the donor can withdraw, only after the end date, and never money held for a visit (`ProgramNotEnded`) |
| Invent or repeat a private batch | The proof must match the worker, day and cards, and each card pays once a day (`InvalidProof`, `NullifierUsed`) |

**Still open.** A valid signature does not prove that care took place. A worker who keeps a patient’s card can still sign, and an audit helps only if the auditor sees the patient hold it. The operator, auditors and clinicians are trusted. A lost card works until the program holder revokes it. The donor and the end date are fixed at deployment. The [security self-review](docs/security-notes.md) covers every finding. There has been no independent audit.

## Privacy

No names or ID numbers go on-chain. The ledger holds a random patient handle, the card’s public key and credential ID, payouts and staff addresses. Labels such as “Patient F” stay in the console’s own records.

Visits still publicly link a handle to a worker, a service and a time, and an outcome shows that the handle finished TB treatment. The [private batch](docs/architecture.md#private-batches) hides handles, cards and services. It still shows the worker, the day and the number of visits, and whoever runs the prover sees the taps.

## Prior art

Simprints identifies patients with biometrics, M-TIBA runs health wallets, and 99DOTS records treatment adherence from phone calls. [Stellar Aid Assist](https://stellar.org/aidassist) sends aid to people on Stellar. Aid Assist pays people. Proof of Care pays for care, and the patient’s own signature triggers the payment.

## Field notes

A TB program holder, kader and local clinic staff described a flat monthly payment and visits documented with signatures and photos. They saw promise in a patient tap but still had questions about how it would work. These were exploratory conversations. [Research and open questions](docs/background.md) explain the design choices.

## Roadmap: designed, not built

1. **Hardware:** test a physical NFC card, and a caregiver’s visit with a real key.
2. **Contract:** set a minimum payment, split the roles that can revoke a card, and ask the patient to confirm an outcome.
3. **Privacy:** give each patient a new handle for every course of treatment.
4. **Payout:** keep donor USDC in escrow and pay workers in rupiah through a licensed partner.
5. **Pilot:** design a study with a TB program holder.

[Before a field pilot](docs/background.md#before-a-field-pilot) has the details and sources.

Built by a primary care physician and smart contract security auditor in South Kalimantan, Indonesia. [MIT license](LICENSE).
