# Hardware runs: YubiKey over USB

These checklists record a physical security key signing a visit that pays a kader on Stellar testnet. The headless `make demo` uses a software authenticator instead.

The product targets FIDO2 NFC cards tapped on a kader's Android phone. No NFC card has been tested on hardware. The key available for these runs is a YubiKey with USB-C and no NFC, so the runs below use USB. The contract does not see the transport, only the signed bytes.

| Run | Status |
|-----|--------|
| [1. Dry run with virtual authenticators](#1-dry-run-with-virtual-authenticators) | Automated (`make e2e`) |
| [2. YubiKey on a desktop](#2-yubikey-on-a-desktop) | Enroll, visit and replay done on the current contract. Audit tap pending. Results in README.md, "Real hardware runs" |
| [3. YubiKey on an Android phone over USB-C](#3-yubikey-on-an-android-phone-over-usb-c) | Planned |

## What you need

- A FIDO2 or U2F security key with USB, for example a YubiKey.
- This repo with `make check` passing, then `make setup` run once.
- For run 3: an Android phone with a USB-C port, Google Play services and a current Chrome, on the same Wi-Fi as the computer, and Android platform-tools (`adb`) on the computer.

## 1. Dry run with virtual authenticators

```bash
make dev          # terminal 1: console + relayer on http://localhost:8787
make e2e          # terminal 2: a virtual NFC card, then a virtual USB key, through the real UI
```

## 2. YubiKey on a desktop

1. Keep `make dev` running.
2. Plug the key into the same computer and open **http://localhost:8787/#/visit** in Chrome or Edge. The tag at the top must say **Stellar testnet**. If it says **Sample data**, you are in the simulation that the public page's **Open app** button opens, and nothing reaches the contract. **Live console** in its footer leads back. `localhost` is a secure context, so WebAuthn works without HTTPS. The RP ID is `localhost`.
   - On Windows with WSL2: run `make dev` inside WSL and open the address in the Windows browser. WSL2 forwards `localhost` to Windows, and the browser reaches the key through Windows. WSL itself cannot see USB keys, so a browser inside WSL would not find it.
3. **Enroll**, then **Enroll a new card**. The browser or operating system shows a security key prompt. Touch the key when it blinks. The page shows **Enrolled as Patient X** with the enroll transaction.
4. **Visit**, select that patient, click **Tap patient card**, touch the key. The page shows **Paid** with the upfront share (70% of the rupiah tariff in TUSD), the share held for the audit window, whether the visit was drawn for audit, the kader balance before and after, and the transaction.
5. **Replay this signature**. Expected: **Rejected: NonceUsed (#3)** with the failed transaction.
6. **Payouts**. If the visit was drawn, click **Patient taps for the auditor** and touch the key again within the 120-second window. Expected: **Audit passed: released ...**. If it was not drawn, wait for the window to end and click **Settle**. Expected: **Released ... to the kader**.
7. **Outcomes**, click **Cured** for that patient, then **Confirm outcome**. Expected: **Bonus paid: ...**.
8. Caregiver delegation. **Enroll**, then **Enroll with a caregiver's card**, and touch the key: here the key plays the caregiver's card. The page shows **Enrolled as Patient Y** with the patient's account and the caregiver's card account. Then repeat steps 4 to 6 for Patient Y: the patient is marked "caregiver's card", and the same key taps for the visit and, if drawn, for the audit.

A patient can have one paid visit per UTC day (`DailyLimit`). To repeat the run on the same day, enroll the key again as a new patient.

The server terminal prints each hash (`enrolled ...`, `paid visit ...`, `replay rejected ...`, `audit passed ...` or `settled ...`, `outcome ...`). Record them as in [step 4](#4-record-the-result).

If the key has a FIDO2 PIN, the browser or operating system may ask for it. Entering it is fine: the contract requires user presence (a touch), not user verification.

## 3. YubiKey on an Android phone over USB-C

Not run yet. The key occupies the phone's USB-C port, so `adb` connects over Wi-Fi (wireless debugging, Android 11 or newer) to forward the console port to the phone.

### Phone setup

1. Settings, About phone: tap "Build number" seven times to enable Developer options.
2. Developer options: turn on **Wireless debugging**, then open it and tap **Pair device with pairing code**. Note the IP address, the pairing port and the six-digit code.
3. Update Chrome and Google Play services from the Play Store.

### Connect and forward the port

Run `adb` where `localhost:8787` reaches the console. On Linux or macOS that is the same machine as `make dev`. On Windows with WSL2, use the Windows platform-tools (`adb.exe` in PowerShell): Windows `localhost` already reaches the server in WSL2, as in run 2.

```bash
adb pair <phone-ip>:<pairing-port>      # enter the six-digit code
adb connect <phone-ip>:<debug-port>     # the port shown on the Wireless debugging screen
adb devices                             # the phone must be listed as "device"
adb reverse tcp:8787 tcp:8787           # phone's localhost:8787 now reaches the console
```

### Enroll, visit, replay

1. Plug the YubiKey into the phone's USB-C port.
2. In Chrome on the phone, open **http://localhost:8787/#/visit**. The tag at the top must say **Stellar testnet**. The **Program** tab shows the program contract.
3. Follow steps 3 to 8 of run 2. When Android shows the security key sheet, choose the USB security key option if it asks, then touch the key.

## 4. Record the result

Paste into the matching column of "Real hardware runs" in README.md:

- the browser and device,
- the care_program contract ID (page footer or `deployments/testnet.json`),
- the enroll, paid visit and rejected replay transaction hashes, and the audit or settle and outcome hashes,
- the video link, if recorded.

Each hash opens at `https://stellar.expert/explorer/testnet/tx/<hash>`. Check that the visit transaction shows a TUSD transfer from the program contract to the kader, and that the replay transaction failed.

## Troubleshooting

| Symptom | Cause and fix |
|---------|---------------|
| No security key option in the prompt | The request asked for user verification or a resident key. This app sets both to "discouraged". If you changed `web/src/card.ts`, revert it. |
| The prompt asks for a PIN | The key has a FIDO2 PIN set. Enter it. The contract only requires the touch (user presence), so the PIN does not change the result. |
| "Card access is unavailable" banner | The page is not a secure context. Open exactly `http://localhost:8787/#/visit`, not the computer's IP address. |
| `BadRpId (#4)` | The contract was deployed for a different RP ID. Run `make setup` again with the RP_ID the browser uses, then restart `make dev`. |
| `OriginMismatch` | `ORIGIN` in `.env` differs from the address bar. Make them identical, including the port. |
| `PatientNotEnrolled (#2)` after a re-run of setup | Each setup deploys a new program. Enroll the key again. |
| `adb pair` or `adb connect` fails | Phone and computer must be on the same Wi-Fi network, and pairing codes expire after a minute. Reopen **Pair device with pairing code** and retry. Update platform-tools if `adb pair` is unknown. |
| Phone cannot load `http://localhost:8787` | Run `adb reverse tcp:8787 tcp:8787` again after every reconnect. Under WSL2, check that the Windows `adb` is used and that `http://localhost:8787` opens in a Windows browser. |
| No `adb` available | Use an HTTPS tunnel instead. For example, run `cloudflared tunnel --url http://localhost:8787` and note the https hostname. Then set `RP_ID=<hostname>` and `ORIGIN=https://<hostname>` in `.env` and run `make setup` and `make dev` again. The contract stores sha256(RP_ID), so setup must run after the change. Quick-tunnel hostnames change on every start. |
