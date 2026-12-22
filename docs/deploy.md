# Hosting the console

`make dev` serves the console on your own computer. This page puts the same server on a public HTTPS address with [Fly](https://fly.io), on Stellar testnet. This repository's console runs that way at [proofofcare.fly.dev](https://proofofcare.fly.dev/#/visit).

## Why Fly

The server is one long-running process with state:

- visits waiting for a card tap are in memory between two requests, the challenge and the signed submit;
- patient and visit lists are files;
- all visitors share a few signing accounts, so their transactions must go out one at a time.

A Vercel Function has no permanent disk, and two requests can reach two instances that do not share memory. Hosting the console there would first need the pending visits, the lists and the queue moved to a hosted database. The public page, guided demo and sample app are static files and can be served from anywhere (`npm run build:web`, then `web/dist`).

Fly runs the server unchanged on one machine with a volume. Run exactly one machine: a second one would have its own memory, lists and queue.

## The address comes first

A WebAuthn card is bound to the site's host name, and the contract stores `sha256(RP_ID)`. The hosted console therefore has its own contracts, keys and records, next to the local ones:

| | Local | Hosted (`DEPLOYMENT=hosted`) |
|---|---|---|
| Secrets | `.env` | `.env.hosted` (gitignored) |
| Public values | `deployments/testnet.json` | `deployments/hosted.json` |
| Records | `app/data/` | the volume, at `/data` |

Changing the address later means a new setup, and enrolling every card again. To use another name, replace `proofofcare` in `fly.toml` (`app`, `RP_ID`, `ORIGIN`, `PUBLIC_SITE_ORIGIN`) and below.

## First deployment

```bash
fly auth login
fly apps create proofofcare

cat > .env.hosted <<'END'
RP_ID=proofofcare.fly.dev
ORIGIN=https://proofofcare.fly.dev
PROGRAM_TUSD=100000
DESK_DAYS=90
END
DEPLOYMENT=hosted npm run setup      # contracts for this address

fly volumes create data --region sin --size 1
grep -E '^(OPERATOR|RELAYER|AUDITOR|CLINICIAN|ENROLLER)_SECRET=' .env.hosted | fly secrets import --stage
fly deploy --ha=false                # one machine
```

Only those five keys leave your computer. The program holder's key (`ADMIN_SECRET`), the TUSD issuer and the kaders' keys stay in `.env.hosted`. The image is built from the files listed in `.dockerignore`, so no `.env` file or local record can enter it.

Open `https://proofofcare.fly.dev/#/visit`. The tag at the top must say **Stellar testnet**. Check it with a software key: `BASE_URL=https://proofofcare.fly.dev E2E_SCREENSHOTS=0 npm run e2e`.

## Limits on a public address

Anyone who opens the console can play every role: enroll a card, fail an audit, attest an outcome. When `ORIGIN` is not localhost the server sets limits:

| Limit | Value |
|---|---|
| Changes per visitor address | 60 in 10 minutes, 120 a day |
| Reads per visitor address | 300 in 10 minutes |
| Transactions for the whole site | 300 per UTC day, or `DAILY_TRANSACTIONS` |

They slow abuse down and do not stop someone with many addresses. The counters are in memory and start over when the server restarts. Transactions from different visitors wait for each other, about 5 seconds each.

Fees are paid by the relayer account directly. The OpenZeppelin Relayer of `make relayer` is not part of the hosted console.

## Upkeep

| Task | Command |
|---|---|
| New version | `fly deploy --ha=false`. Lists on the volume stay. Visits waiting for a tap are lost: tap again |
| Logs | `fly logs` |
| After a testnet reset, when `DESK_DAYS` have passed, or when the program is out of TUSD | `DEPLOYMENT=hosted npm run setup`, then the `fly secrets import` line, then `fly deploy --ha=false`. Cards enroll again |
| Stop paying | `fly apps destroy proofofcare` deletes the machine and the volume |

## Try the image locally

Against the local deployment, with `make dev` stopped:

```bash
docker build -t proofofcare .
grep -E '^(OPERATOR|RELAYER|AUDITOR|CLINICIAN|ENROLLER)_SECRET=' .env > .env.image
docker run --rm -p 127.0.0.1:8787:8787 --env-file .env.image -e HOST=0.0.0.0 -e DATA_DIR=/data proofofcare
make e2e        # in another terminal
```
