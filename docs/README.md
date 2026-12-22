# Proof of Care documentation

[Project overview](../README.md) · [Guided visit](https://proofofcare.fly.dev/#/demo) · [Testnet receipts](evidence.md)

| I want to… | Start here |
| --- | --- |
| Evaluate the prototype | [Field research and open questions](background.md) · [Hardware and transaction evidence](evidence.md) |
| Trace a payment | [Contracts and data flow](architecture.md) · [Trust assumptions and findings](security-notes.md) |
| Run the code | [Local checks](#local-checks) · [Testnet setup](#testnet-setup) · [Optional integrations](#optional-integrations) |
| Work on the UI | [Web development](#web-development) · [Browser tests](#browser-tests) · [Artwork and fonts](artwork.md) |
| Connect a security key or host the console | [Hardware checklist](hardware-run.md) · [Deployment guide](deploy.md) |
| Diagnose a failure | [Settings](reference.md) · [Troubleshooting](reference.md#troubleshooting) · [Contract errors](reference.md#contract-errors) |

Run commands from the repository root. [Make](../Makefile) installs npm dependencies when needed. Without Make, run `npm ci` once and use the [npm scripts](../package.json) below. Shell examples use POSIX syntax.

## Local checks

Install **Node.js 22.12 or later** and [rustup](https://rustup.rs/). The [toolchain file](../rust-toolchain.toml) pins Rust 1.98.1, `wasm32v1-none`, rustfmt and Clippy. A first build downloads dependencies. These checks use no Stellar accounts or testnet services.

```sh
rustup toolchain install
make test
make lint
```

| Task | npm equivalent | Coverage |
| --- | --- | --- |
| `make test` | `npm test` | Rust workspace, native [batch statement](../zk/core/), TypeScript checks for app, web and browser tests, then Vitest |
| `make lint` | `npm run lint:contract` | Rust formatting in both workspaces and Clippy on all targets in the root workspace |
| `make build` | `npm run build:contract && npm run build:web` | Seven contract Wasm files under `target/wasm32v1-none/release/` and the site under `web/dist/` |

The build also needs [Stellar CLI 30.0.1 or later](https://developers.stellar.org/docs/tools/cli/install-cli). After `make build`, run `cargo test -p care-program -- --ignored` to compare audit selection costs in the compiled Wasm. This test needs the build output.

The root [Rust workspace](../Cargo.toml) uses Soroban SDK 30.1.0. The [allowlist policy](../contracts/function_allowlist/Cargo.toml) uses 28.0.0 for `stellar-accounts` 0.8.0. Both versions belong in [Cargo.lock](../Cargo.lock).

## Testnet setup

Install the local tools above, including Stellar CLI. Allow access to Stellar testnet, Friendbot and Frankfurter. Run `make check` (`npm run check`) to verify tool versions, protocol 30 and Friendbot reachability. This read-only check does not test the exchange-rate service.

**Choose one of the following runs.** Both generate fresh throwaway keys, fund accounts through Friendbot, build and deploy contracts, mint 1,000 TUSD by default, register roles and post a beacon. Both replace the secrets in `.env` and overwrite [deployments/testnet.json](../deployments/testnet.json). Setup preserves other settings. Keep any deployment you need to reuse in a separate working copy.

### Interactive console

```sh
make setup       # npm run setup
make dev         # npm run dev
```

Open [localhost:8787](http://localhost:8787/#/demo). Choose **Tap test card**, send the same signature again and follow the audit or settlement step. The guided visit uses a browser-generated key and real test tokens. Keep the same browser and origin for a second tap.

For a manual visit, open [Enroll](http://localhost:8787/#/enroll), select **Use a test card** or [connect a USB key](hardware-run.md), then start a visit for the new patient. **Payouts** shows reserves and grant deposits. **Outcomes** lets the demo clinician attest an outcome. **Program** shows the active contracts.

`make dev` builds the site once and runs the [Hono server](../app/src/server.ts). Stop it before running setup again. After redeploying, restart it and enroll fresh credentials. The server ignores local lists belonging to an older program.

### Headless demo

```sh
make demo        # npm run demo
```

Allow about eight minutes, including the two-minute audit window. The [script](../app/scripts/demo.ts) runs the following checks with Node software authenticators.

- Check pricing and caps, reject a changed worker, pay a visit and reject its replay in simulation and on-chain.
- Check the beacon, daily limit, audit outcomes, settlement and bonus eligibility.
- Exercise caregiver delegation, grant deposits and admin rules.
- Revoke a lost card and enroll its replacement, remove a worker, and return unspent funds to the donor.
- Try a separate Reflector EUR quote and, if configured, fee sponsorship.

Look for the summary and `DEMO PASSED`. A failed check or script error exits nonzero. `SKIP` can mean Reflector was unavailable, no delegated visit was drawn for audit or the optional relayer was absent. Addresses, exchange rates and audit selections vary. Compare the [recorded run](evidence.md#visit-and-audit) by outcome.

### Program administration

The console's keys can enroll patients but cannot remove anyone. The program holder and the donor use a separate command on the machine that ran setup. Prefix it with `DEPLOYMENT=hosted` for the public console's program.

```sh
npm run admin -- revoke-patient <handle>   # a lost card, by its 64-character handle
npm run admin -- remove-kader <G...>       # also remove-auditor and remove-clinician
npm run admin -- register-kader <G...>     # also register-auditor and register-clinician
npm run admin -- withdraw-unspent          # the donor, after the program's end date
```

The console's `/api/patients` address lists each patient's label and handle.

## Web development

For a **static preview** with Node alone, run `npm ci`, `npm run build:web`, then `npm run preview -w web`. Open [localhost:4173](http://localhost:4173/). The landing page works independently. The guided visit and console need a same-origin API, which the preview server does not proxy.

For **hot reload with testnet**, complete setup, stop any existing console and use two terminals.

```sh
# Terminal 1
ORIGIN=http://localhost:5173 make dev
```

```sh
# Terminal 2
npm run dev -w web
```

Open [localhost:5173](http://localhost:5173/). [Vite](../web/vite.config.ts) forwards `/api` to port 8787. The server checks the exact origin of assertions, including the port. The RP ID remains `localhost`. Build with `PUBLIC_SITE_ORIGIN` for an absolute social image URL.

The [landing page](../web/src/landing.ts) renders at build time. [Routing](../web/src/main.ts) loads the [guided visit](../web/src/demo.ts) or [console](../web/src/console/index.ts) on demand. English and Indonesian copy live together. The console separates [visits](../web/src/console/visits.ts) from [reviews](../web/src/console/reviews.ts).

## Browser tests

For **local UI checks**, only Node and Chromium are needed. Run `npm ci` first on a fresh checkout.

```sh
npm run typecheck -w web
npx playwright install chromium-headless-shell
npm run test:local -w web
```

The [local suite](../web/e2e/local.ts) builds the site and blocks external requests. A [fake server](../web/e2e/fake-server.ts) uses [fixture data](../web/e2e/snapshot.json) and verifies software-card signatures in memory. It submits no transactions. Tests cover phone, tablet and desktop layouts, empty lists and disconnected screens.

<details>
<summary>Optional screenshots, accessibility scans and web lint</summary>

```sh
tools_dir="$(mktemp -d)"
npm install --prefix "$tools_dir" --no-audit --no-fund axe-core@4.14.1 oxlint@1.99.0
AXE_SOURCE="$tools_dir/node_modules/axe-core/axe.min.js" SHOTS="$tools_dir/screens" npm run test:local -w web
"$tools_dir/node_modules/.bin/oxlint" web/src web/e2e web/vite.config.ts --deny-warnings
```

`SHOTS` alone enables capture. Use an absolute path outside the repository. See [local examples](artwork.md#local-screenshots). The optional strict Oxlint check runs separately from `make lint`. Existing unused bindings and redundant spreads cause it to exit nonzero.

</details>

For **connected browser tests**, keep the default `make dev` running and use another terminal.

```sh
E2E_SCREENSHOTS=0 make e2e
```

Make installs Chromium. With npm, install it as above, then run `E2E_SCREENSHOTS=0 npm run e2e`. The [connected suite](../web/e2e/virtual-authenticator.ts) sends transactions with virtual NFC and USB authenticators, a caregiver USB credential and a guided test card. It exercises both replay and the selected settlement path.

Without `E2E_SCREENSHOTS=0`, the first transport overwrites the [testnet screenshots](screenshots/). Use `E2E_TRANSPORTS=usb` or `nfc` to limit transports, `E2E_CAREGIVER=0` and `E2E_DEMO=0` to skip additional runs, or `BASE_URL` to target another console.

## Optional integrations

These commands use **testnet**. Each has an equivalent `npm run <target>`. The last three require an existing setup and write their own [deployment records](../deployments/). They run outside the web console.

| Command | Requirements and effects |
| --- | --- |
| `make relayer` | Docker with Compose and a free loopback port 8788. Starts [OpenZeppelin Relayer and Redis](../relayer/docker-compose.yml), funds the fee account and writes `relayer/.env`. Run before starting the console or demo. Repeating the command reuses its keys. |
| `make cctp` | Creates an Arc testnet wallet in `.env.cctp`, deploys a USDC program and receiver, then runs a preflight. With the default amount, request at least 5.5 test USDC from [Circle's faucet](https://faucet.circle.com/) for the printed address. The script exits with code 2 if short. Rerun to bridge 5 USDC, allow 0.5 for gas and pay a visit. |
| `make offramp` | Needs DEX liquidity and Stellar's test anchor. Make installs Chromium, or install it before `npm run offramp`. A donor buys 5 test USDC. A simulated card earns a payment, then the worker withdraws the upfront share rounded down to cents. The bank payout is simulated. |
| `make zk` | Builds the project first. With npm, run both build scripts before `npm run zk`. Deploys a verifier and a batch contract, funds 100 TUSD, publishes a five-card root, proves three taps and tests alteration, replay and root revocation. |

**Bridge retries.** Preserve `.env.cctp`, the setup keys and [the CCTP record](../deployments/cctp-testnet.json) during a run. The [script](../app/scripts/cctp.ts) resumes an unfinished run with a recorded burn for the same wallet. A completed run starts a fresh program on the next invocation and can burn again.

**Proving environment.** Use Docker, Git and [RISC Zero tools](https://dev.risczero.com/api/zkvm/install). Install the RISC Zero Rust toolchain and the two tools pinned to 3.2.0. See [CI](../.github/workflows/ci.yml) for the guest toolchain.

```sh
rzup install rust 1.97.0
rzup install cargo-risczero 3.2.0
rzup install r0vm 3.2.0
```

Allow about 15 GB for images, 6 GB of free memory plus swap and about 20 minutes before the UTC day changes. Avoid other heavy builds. Without a systemd user session, the host prover runs uncapped. The [Docker wrapper](../zk/bin/docker) limits the Groth16 step. Inputs and salts stay in `app/data/zk/`. See [memory settings](reference.md#optional-tools) and [the recorded proof](evidence.md#private-batch).

## Contributing

Start with the relevant [contract](../contracts/), [server module](../app/src/), [script](../app/scripts/), [web source](../web/src/) or [proof workspace](../zk/). Describe the change, how you tested it and any effect on the trust model. Use conventional commit messages. Run `make test` and `make lint` before committing. For UI changes, include the local browser suite.

Check internal links with `lychee --offline --include-fragments --no-progress './*.md' './docs/**/*.md'`. [CI](../.github/workflows/ci.yml) checks the full checkout, builds Wasm and the guest image and flags differences from the recorded hashes. Keep unrelated generated snapshots, secrets, local records and proving inputs out of pull requests.
