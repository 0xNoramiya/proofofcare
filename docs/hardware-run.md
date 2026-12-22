# Test a physical security key

[Developer guide](README.md) · [Recorded USB runs](evidence.md#physical-usb-key) · [WebAuthn settings](../web/src/card.ts)

A USB YubiKey has signed visits on Windows and Android and an audit on Windows. Physical NFC remains untested. Chrome's virtual authenticators exercise the browser flow without establishing hardware compatibility.

## Prepare the console

Complete [testnet setup](README.md#testnet-setup) and keep `make dev` running. Use a USB security key that supports ES256 through FIDO2 or U2F. To check the connection first, run `E2E_SCREENSHOTS=0 make e2e` in a second terminal. It creates real testnet records using virtual credentials.

## Desktop USB

1. Plug the key into the computer and open [Enroll](http://localhost:8787/#/enroll) in Chrome or Edge. Confirm **Stellar testnet**. With WSL2, run the server in WSL and use the Windows browser for USB access.
2. Choose **Enroll a new card**. Follow the browser or operating system prompt and touch the key. Save the new patient label and enrollment transaction.
3. Choose **Start a visit** or select that patient on **Visit**. Choose **Tap patient card** and touch the key. Check the amount paid, the held share, the audit decision and the transaction link.
4. Choose **Replay this signature**. Expect `NonceUsed` (#3) and no second payment. Save the failed transaction.
5. Open **Payouts and audits** and find the same label. For a selected visit, choose **Patient taps for the auditor** and touch the key before the 120-second deadline. For an unselected visit, wait for **Settle** to become available. Confirm the held amount was released. An expired audit returns that amount to the program on settlement.
6. For the direct enrollment, open **Outcomes**, choose **Cured** for that fictional patient and select **Confirm outcome**. Check the one-time bonus.

**Optional caregiver test.** Under **Enroll**, choose **Enroll with a caregiver’s card**. The key now represents the caregiver. Save the new patient and card account addresses. Repeat steps 3 to 5 with this credential. The delegated flow covers visits and audits only.

Each patient handle can receive one paid visit per UTC day. To repeat the test today, enroll a fresh fictional patient.

## Android USB-C checklist

The [recorded Android visit](evidence.md#physical-usb-key) used the [hosted console](https://proofofcare.fly.dev/#/enroll). To repeat that path, plug the key into the phone and follow the [desktop steps](#desktop-usb) from step 2 on the hosted site.

For a **local server**, the following alternative uses wireless debugging so the phone's USB-C port remains free for the key. Use Android 11 or newer, a current Chrome and Google Play services, and Android platform-tools on a computer connected to the same Wi-Fi network.

1. Enable Developer options by tapping **Build number** seven times under **About phone**. Enable **Wireless debugging** in Developer options.
2. Open **Pair device with pairing code**. Note the IP address, pairing port and code. The connection port is on the main wireless debugging screen and can differ from the pairing port.
3. Run the following commands on the machine where `localhost:8787` reaches the console. Replace the values in angle brackets. For WSL2, use Windows `adb.exe` in PowerShell.

```text
adb pair <phone-ip>:<pairing-port>
adb connect <phone-ip>:<debug-port>
adb devices
adb reverse tcp:8787 tcp:8787
```

Enter the pairing code when prompted. Check that the device is listed as `device`. Port forwarding lets the phone use the same localhost RP ID as the desktop.

4. Plug the key into the phone. In Chrome on the phone, open [the local enrollment page](http://localhost:8787/#/enroll). Follow the [desktop steps](#desktop-usb) from step 2, choosing USB if prompted.
5. After testing, remove the port forward with `adb reverse --remove tcp:8787` and disable wireless debugging.

## Record a result

Use the [existing hardware results](evidence.md#physical-usb-key) as a model. Record the UTC date, device, browser, transport, origin, program ID from **Program** and each transaction hash. Include the audit or settlement result and an outcome transaction if applicable. Keep any video free of secrets or identifiable patient information.

Check the enrollment, transfer to the worker and failed replay using the console's explorer links. Label each run by credential type. An assertion reports the user presence flag, but does not tell the contract which transport was used.

## Troubleshooting

| Symptom | What to check |
| --- | --- |
| No security key option | Confirm the key supports ES256. The [browser request](../web/src/card.ts) asks for a roaming key and discourages user verification and resident credentials. |
| PIN prompt | Some keys or platforms require a PIN. Use only the trusted browser or system prompt. The contract requires user presence and accepts assertions with or without user verification. |
| Card access unavailable | Open the exact localhost URL or a trusted HTTPS origin. A plain HTTP LAN address is unsuitable for WebAuthn. |
| `BadRpId` | Compare the browser host, **Program** RP ID and the deployed RP ID. A new RP ID needs fresh setup and enrollment. |
| `OriginMismatch` | Match `ORIGIN` to the address bar, including the port. Restart the server. |
| Pairing fails or the phone cannot connect | Refresh the pairing code, check both ports, verify Wi-Fi and update platform-tools. Repeat `adb reverse` after reconnecting. |
| No `adb` | Use a separate [HTTPS deployment](deploy.md) with its own RP ID and origin. A temporary tunnel also needs these settings before setup. A new tunnel hostname requires another deployment and exposes the unauthenticated console to the network. |
