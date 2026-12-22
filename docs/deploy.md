# Hosting the testnet console

[Developer guide](README.md) · [Configuration](reference.md) · [Hosted receipts](evidence.md#programs-and-roles)

The [public console](https://proofofcare.fly.dev/#/visit) runs the site and its signing server on one [Fly](https://fly.io/) machine. **Anyone with access can enroll credentials, fail audits and attest outcomes.**

## Deployment model

The landing page is static. The guided visit and console require the [same-origin API](../web/src/api.ts). The [server](../app/src/server.ts) keeps pending challenges and recent replay data in memory, writes patient and visit lists to disk and serializes operations that share signing accounts.

Run **one machine with a persistent volume**. Another instance would have its own queue, pending challenges and lists. Horizontal scaling or serverless hosting would first require shared records, pending state and transaction coordination.

| Resource | Local | Hosted |
| --- | --- | --- |
| Setup secrets | `.env` | `.env.hosted` on the setup machine |
| Public deployment | [testnet.json](../deployments/testnet.json) | [hosted.json](../deployments/hosted.json) |
| Console records | `app/data/` | `/data` on Fly |
| WebAuthn RP ID | `localhost` | The public host name |

The [Dockerfile](../Dockerfile) builds the site and copies the public deployment records into the image. The runtime uses Node's type stripping. The [build context](../.dockerignore) excludes local keys and records.

## First deployment

Use the [testnet prerequisites](README.md#testnet-setup), the Fly CLI and a Fly account. The following commands create hosted resources and new Stellar testnet contracts. Use a fresh working copy for your own site. A new setup replaces the hosted keys and snapshot.

1. Choose an available app name. In [fly.toml](../fly.toml), set `app` to that name, `RP_ID` to its `.fly.dev` host, and both `ORIGIN` and `PUBLIC_SITE_ORIGIN` to its full HTTPS origin. The latter is a build argument for the social image. Set these before setup. A new RP ID requires redeployment and re-enrollment.
2. From the repository root, create the app and contracts. The example reads the app name from the edited file. It uses the configured Singapore region (`sin`).

```sh
npm ci
app_name="$(sed -n 's/^app = "\([^"]*\)"/\1/p' fly.toml)"
fly auth login
fly apps create "$app_name"

umask 077
cat > .env.hosted <<END
RP_ID=$app_name.fly.dev
ORIGIN=https://$app_name.fly.dev
PROGRAM_TUSD=100000
DESK_DAYS=90
END
DEPLOYMENT=hosted npm run setup
fly volumes create data --region sin --size 1
```

3. Stage only the five operational keys and deploy a single machine. Keep the program holder, donor, issuer and worker keys on the setup machine.

```sh
grep -E '^(OPERATOR|RELAYER|AUDITOR|CLINICIAN|ENROLLER)_SECRET=' .env.hosted | fly secrets import --stage
fly deploy --ha=false
```

4. Open the site's `/#/program` page. Confirm **Stellar testnet**, the RP ID and the program address against [the hosted snapshot](../deployments/hosted.json). For an optional connected check, install Chromium as in [browser tests](README.md#browser-tests) and run `BASE_URL="https://$app_name.fly.dev" E2E_SCREENSHOTS=0 npm run e2e`. This sends testnet transactions.

## Public limits

When the host in `ORIGIN` differs from both `localhost` and `127.0.0.1`, the [server](../app/src/server.ts) enables the following [in-memory limits](../app/src/limits.ts).

| Scope | Default |
| --- | --- |
| API reads per visitor address, except `GET /api/config` | 300 per 10 minutes |
| API writes per visitor address | 60 per 10 minutes and 120 per 24 hours |
| Budget across visitors | 300 operations per UTC day, configurable with `DAILY_TRANSACTIONS` |

The budget counts enrollment, visit submission and replay, audit pass and fail, settlement and outcome requests, excluding HTTP 400 responses. A caregiver enrollment can send multiple transactions. The budget is an approximate control on requests. The counters reset on restart. Fly provides the visitor address through `fly-client-ip`. These limits cannot prevent abuse from multiple addresses.

The hosted console pays fees directly through its testnet accounts. A call that costs more than about 429 XLM is paid through a fee bump from the same account. The optional local OpenZeppelin Relayer is outside the image.

## Upkeep

- For a new version, run `fly deploy --ha=false`. Records on the volume survive. Request a new challenge for any interrupted visit. Use `fly logs` to diagnose startup failures.
- After a testnet reset, desk expiry or depletion of the program, repeat hosted setup with the existing host settings, stage the five new secrets and deploy the new image. Keep the snapshot and keys from the same run. Enroll cards again.
- To revoke a lost card or remove staff, run the [admin command](README.md#program-administration) on the setup machine with `DEPLOYMENT=hosted`.
- To permanently retire your own demo, `fly apps destroy "$app_name"` removes the app and its volume. Verify the app name and preserve needed records first.

## Check the image locally

With local setup complete and `make dev` stopped, use a temporary environment file. This example uses the default local origin and RP ID.

```sh
docker build -t proofofcare .
(
  env_file="$(mktemp)"
  trap 'rm -f "$env_file"' EXIT
  grep -E '^(OPERATOR|RELAYER|AUDITOR|CLINICIAN|ENROLLER)_SECRET=' .env > "$env_file"
  docker run --rm -p 127.0.0.1:8787:8787 --env-file "$env_file" \
    -e HOST=0.0.0.0 -e DATA_DIR=/data proofofcare
)
```

Open [the local console](http://localhost:8787/#/program) or run `E2E_SCREENSHOTS=0 make e2e` in another terminal. This container has no volume. Its local lists disappear when it exits.
