# Hardware run: Android phone + FIDO2 NFC card

This checklist records a real card tap paying a kader on Stellar testnet. The headless `make demo` uses a software authenticator. This run replaces it with a physical card and a phone.

Never enroll a real patient. Use a test card and the fictional labels the app assigns.

## What you need

- An Android phone with NFC, Google Play services, and a current Chrome.
- A FIDO2 or U2F NFC security key or card. A fresh card without a PIN is simplest.
- A USB cable and `adb` (Android platform-tools) on the computer.
- This repo with `make check` passing.

## 1. Dry run on desktop (optional, 2 minutes)

Before touching the phone, confirm the web flow with Chrome's virtual authenticator:

```bash
make setup        # fresh deployment, writes .env and deployments/testnet.json
make dev          # terminal 1: console + relayer on http://localhost:8787
make e2e          # terminal 2: drives the UI with a virtual U2F/NFC authenticator
```

To do the same by hand in desktop Chrome: open http://localhost:8787, open DevTools, then More tools, then WebAuthn. Tick "Enable virtual authenticator environment" and add an authenticator with protocol **U2F**, transport **NFC**, resident key **off**, user verification **off**. Then follow steps 4 and 5 below with mouse clicks instead of taps.

## 2. Phone setup

1. Settings, About phone: tap "Build number" seven times to enable Developer options.
2. Developer options: turn on **USB debugging**.
3. Settings, Connected devices: turn on **NFC**.
4. Update Chrome and Google Play services from the Play Store.
5. Connect the phone by USB and accept the "Allow USB debugging" prompt.

```bash
adb devices                      # the phone must be listed as "device", not "unauthorized"
```

## 3. Start the console and forward the port

```bash
make setup                       # skip if you just ran it; every run deploys a fresh program
make dev                         # keep this running
adb reverse tcp:8787 tcp:8787    # phone's localhost:8787 now reaches the computer
```

On the phone, open Chrome at **http://localhost:8787**. You should see the "Testnet demo. Never enroll a real patient." banner and the program contract in the footer. `localhost` is a secure context, so WebAuthn is available without HTTPS. The RP ID is `localhost`.

## 4. Enroll the card

1. Tap **Enroll card / Daftarkan kartu**, then **Enroll a new card**.
2. Android shows a security key sheet. Choose the security key option if it asks, then hold the card flat against the back of the phone, near the NFC antenna, until it vibrates.
3. The page shows **Enrolled as Patient A** with a transaction link. That is the admin's `enroll` transaction.

## 5. Record a visit

1. Tap **Visit / Kunjungan**, select **Patient A**, keep the service "TB treatment-support visit".
2. Tap **Tap patient card**. The three steps light up: challenge from the contract, card tap, Stellar payment.
3. Hold the card to the phone when the sheet appears.
4. The result page shows **Paid 3 TUSD**, the kader balance before and after, and the transaction hash.
5. Tap **Replay this signature**. Expected: **Rejected: NonceUsed (#3)** and a link to the failed transaction.

The server terminal also prints each transaction hash (`enrolled ...`, `paid visit ...`, `replay rejected ...`).

## 6. Record the result

Paste into the "Real-card run" section of README.md:

- the enroll transaction hash (step 4),
- the paid visit transaction hash (step 5.4),
- the rejected replay transaction hash (step 5.5),
- the care_program contract ID from the footer or `deployments/testnet.json`,
- the video link.

Each hash opens at `https://stellar.expert/explorer/testnet/tx/<hash>`. Check that the visit transaction shows a 3 TUSD transfer from the program contract to the kader.

## Troubleshooting

| Symptom | Cause and fix |
|---------|---------------|
| The sheet offers no NFC or security key option | The request asked for user verification or a resident key. This app sets both to "discouraged". If you changed `web/src/card.ts`, revert it. Also confirm NFC is on. |
| The sheet asks for a PIN, then fails | Android cannot do user verification over NFC. Use a card without a PIN set, or reset the card's FIDO applet. |
| "WebAuthn unavailable" banner | The page is not a secure context. Open exactly `http://localhost:8787` (not the computer's IP) through `adb reverse`. |
| `BadRpId (#4)` | The contract was deployed for a different RP ID. Run `make setup` again with the RP_ID the phone uses, then restart `make dev`. |
| `OriginMismatch` | `ORIGIN` in `.env` differs from the address bar. Make them identical, including the port. |
| `PatientNotEnrolled (#2)` after a re-run of setup | Each setup deploys a new program. Enroll the card again. |
| `adb reverse` fails | Run `adb kill-server && adb start-server`, reconnect the cable, accept the prompt again. |
| Chrome refuses WebAuthn on localhost | Use an HTTPS tunnel instead. For example, run `cloudflared tunnel --url http://localhost:8787` and note the https hostname. Then set `RP_ID=<hostname>` and `ORIGIN=https://<hostname>` in `.env` and run `make setup` and `make dev` again. The contract stores sha256(RP_ID), so setup must run after the change. Quick-tunnel hostnames change on every start. |
