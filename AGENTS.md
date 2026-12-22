# Working in Proof of Care

Read the [project overview](README.md) for product scope and the [developer guide](docs/README.md) for commands, npm equivalents and integration prerequisites. The [configuration and error reference](docs/reference.md) covers environment variables, contract error codes and troubleshooting.

## Commands

- Use Node.js 22.12+ (tested with 22.24.0), `rustup toolchain install` at the repository root and Stellar CLI 30.0.1+. Use the committed Cargo and npm lockfiles. The allowlist policy uses SDK 28 alongside SDK 30 for the other contracts.
- `make test` runs contract and batch tests, TypeScript checks and Vitest. `make lint` checks both Rust workspaces for formatting and the root workspace with Clippy. Neither sends testnet transactions.
- `make build` produces the contract Wasm files and `web/dist/`. Then run `cargo test -p care-program -- --ignored` for the Wasm-level audit cost test. [CI](.github/workflows/ci.yml) compares Wasm hashes and the guest image ID with the public records.
- For UI work run [the local browser suite](docs/README.md#browser-tests). It uses a fake server only in tests. The connected suite, `make e2e`, requires `make dev`, sends transactions and replaces `docs/screenshots/*.png` unless `E2E_SCREENSHOTS=0`.
- `npm run admin -- <action>` revokes a card, removes staff or returns unspent funds. It sends transactions. See [program administration](docs/README.md#program-administration).
- `make check` is read-only against testnet. `make setup` and `make demo` always deploy fresh contracts and replace secrets in `.env` and the public `deployments/testnet.json`. Restart `make dev` and re-enroll after either. The headless demo includes setup.
- [Optional integrations](docs/README.md#optional-integrations) each have their own state. Preserve the CCTP wallet and record across retries. Run nothing else heavy while proving.

## Environment variables

`make setup` and `make demo` write the keys to `.env`, which is gitignored and gets mode 0600 when it is created. The scripts never print secret values. The [full reference](docs/reference.md#local-settings) also covers the relayer, bridge and prover settings.

| Name | Set by | Purpose |
| --- | --- | --- |
| `ADMIN_SECRET`, `ISSUER_SECRET`, `KADER_SECRET`, `KADER2_SECRET` | setup | Program holder, TUSD issuer and two worker accounts. The server does not use them |
| `OPERATOR_SECRET` | setup | Posts the daily beacon and the USD/IDR rate |
| `RELAYER_SECRET` | setup | Submits transactions and pays fees |
| `DONOR_SECRET` | setup | Withdraws unspent funds after the program ends. The server does not use it |
| `AUDITOR_SECRET`, `CLINICIAN_SECRET` | setup | Pass or fail audits. Attest outcomes |
| `ENROLLER_SECRET` | setup | Enrollment desk key, limited to `enroll` and `enroll_account` |
| `RP_ID`, `ORIGIN` | you | Default `localhost` and `http://localhost:$PORT`. Set `RP_ID` before setup because the contract stores its hash |
| `HOST`, `PORT` | you | Default `127.0.0.1` and `8787` |
| `PROGRAM_TUSD`, `PROGRAM_DAYS`, `DESK_DAYS`, `USD_IDR_RATE` | you | Setup funding (`1000`), program length (`365`), desk key lifetime (`30`) and a manual rate instead of the ECB rate |
| `DAILY_TRANSACTIONS` | you | Daily transaction budget on a public origin (`300`) |
| `DEPLOYMENT`, `DATA_DIR`, `STELLAR_RPC_URL` | you | Export these in the shell. They are read before `.env` |

## Expected output of `make demo`

The demo prints setup steps, checks, transaction hashes, explorer links and a summary. See the [recorded payments and refusals](docs/evidence.md) for real examples. The rate, addresses, draws and hashes vary.

Shortened sample. `...` marks omitted lines.

```text
== Proof of Care demo: fresh deployment on Stellar testnet ==

[1/9] Generating and funding accounts (friendbot)
...
[5/9] Deploying fx_oracle and posting the USD/IDR rate
    rate      1 USD = 18380 IDR (ECB via frankfurter.dev, 2026-12-21)
...
[9/9] Writing .env (secrets) and deployments/testnet.json (public)
...
[demo 1/13] Rupiah tariff, converted by the fx_oracle
    PASS  quote converts the rupiah tariff at the posted rate: Rp 50.000 = 2.7203482 TUSD
...
[demo 4/13] Visit: challenge with today's beacon, card signs, relayer submits
    PASS  visit pays the upfront share at once: +1.9042437 TUSD (70% of 2.7203482 TUSD)
    PASS  the rest is held in the program: 0.8161045 TUSD reserved until the audit window ends
...
[demo 5/13] Replaying the same signed payload
    PASS  replay is rejected in simulation: NonceUsed (#3)
...
[demo 11/13] The program's admin: an OpenZeppelin smart account with context rules
...
== Summary ==
...
DEMO PASSED
```

A passing run ends in `DEMO PASSED`. Expect 39 summary rows with the optional relayer in a full run, or 38 with its two checks replaced by one `SKIP`. A missing Reflector quote or no delegated audit draw can also produce `SKIP`. A failed check prints `FAIL` and ends in `DEMO FAILED` with exit code 1.

## Troubleshooting

| Symptom | Fix |
| --- | --- |
| Wrong Rust version or missing Wasm target | Run `rustup toolchain install` in the repository |
| Missing setup or `EnrollmentDeskRefused` | Run `make setup`, restart `make dev` and enroll again |
| Friendbot errors or HTTP 5xx | The scripts retry. If one still fails, run `make check`, then repeat the command |
| `txInsufficientBalance`, or fees of tens of XLM | Testnet storage rent is far above normal. Wait and retry, or add test XLM to the paying account. A failed setup keeps the old keys |
| `StalePrice` or a rate fetch failure | Check access to `api.frankfurter.dev`, or set `USD_IDR_RATE` |
| `BadBeacon` or `DailyLimit` | The UTC day changed, or the patient was already paid today. Start a new visit, or enroll another patient |
| `NotSettleable` after the countdown | Ledger time can lag. Wait a few seconds and retry |

See [all symptoms](docs/reference.md#troubleshooting) and [contract error codes](docs/reference.md#contract-errors).

## Implementation notes

- [Direct visits](docs/architecture.md#direct-visit) have a tested check order. Preserve error numbers and the shared assertion checks in [proof-webauthn](contracts/webauthn/). [The app](app/src/stellar.ts) decodes contract errors from the deployed spec and reads audit selection from the event.
- [Smart account calls](app/src/smartaccount.ts) use the kit's `signAuthEntryWithSigners` for program calls and its digest and signer encoding for changes to the account itself. The desk rule permits only `enroll` and `enroll_account`.
- [The batch statement](zk/core/src/lib.rs), [care_batch](contracts/care_batch/src/lib.rs) and [TypeScript](app/src/zk.ts) share fixed vectors. Changes to the statement or guest may change the image ID. Reproduce with `make zk` when refreshing the deployment.
- Keep the prover and [verifier parameters](zk/verifier/parameters.json) on RISC Zero 3.2.0, selector `0x2f34b762`. Never use an earlier release. See [R-05](docs/security-notes.md#r-05-verifier-parameters).
- The [hosted image](Dockerfile) runs Node with type stripping. Use erasable TypeScript syntax only in `app/`. Keep [.dockerignore](.dockerignore) restrictive. [Hosted setup](docs/deploy.md) selects separate secrets and records. The image includes `deployments/hosted.json`.
- The [public site](web/src/landing.ts) links to the README headings [Field notes](README.md#field-notes) and [Deployment on testnet](README.md#deployment-on-testnet) and to [the security self-review](docs/security-notes.md). Keep those links working. [Public receipts](web/src/records.ts) are pinned independently of local setup.

## Conventions

- Conventional commits (`feat:`, `fix:`, `docs:`, `test:`, `build:`).
- `make test` and `make lint` pass before every commit. CI runs these checks without contacting testnet.
- Never commit `.env`, `.env.hosted`, keys, or `app/data/`. `deployments/*.json` hold public values only.
- No em dashes in prose.
