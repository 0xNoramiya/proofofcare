# Configuration and troubleshooting

[Developer guide](README.md) · [Troubleshooting](#troubleshooting) · [Contract errors](#contract-errors)

## Local settings

[Setup](../app/scripts/setup.ts) works without an existing `.env`. To customize the run, use the optional values in [the example](../.env.example). If you create a file before setup, give it owner-only permissions (`chmod 600 .env` on Unix). Setup requests mode 0600 for new files. Existing files retain their permissions.

| Variable | Default | Effect |
| --- | --- | --- |
| `RP_ID` | `localhost` | Host name without scheme or port. Setup stores its hash on-chain. Changing it requires new contracts and enrollment. |
| `ORIGIN` | `http://localhost:$PORT` | Exact browser origin for signed assertions. Include the scheme and nonstandard port, without a trailing slash. |
| `HOST`, `PORT` | `127.0.0.1`, `8787` | HTTP bind address. Keep the unauthenticated server on loopback for local use. |
| `PROGRAM_TUSD` | `1000` | Whole test dollars minted to the program during setup. |
| `PROGRAM_DAYS` | `365` | Days until the program ends and the donor can withdraw unspent funds. Stored on-chain at setup. |
| `DESK_DAYS` | `30` | Desk lifetime in units of 17,280 ledgers. Actual elapsed time can vary. |
| `USD_IDR_RATE` | ECB via Frankfurter | Override IDR per USD for setup or refresh. For example, `16500` is recorded as a manual rate. |
| `DAILY_TRANSACTIONS` | `300` | Daily budget for selected public API operations. See [request limits](deploy.md#public-limits). |

Export the following in the shell **before** starting a process. [Configuration paths](../app/src/config.ts) and the [RPC URL](../app/src/stellar.ts) are selected before the server or scripts load an environment file.

| Variable | Behavior |
| --- | --- |
| `DEPLOYMENT` | Defaults to `testnet`. The value `hosted` selects `.env.hosted`, [hosted.json](../deployments/hosted.json) and `app/data/hosted/`. See [Fly configuration](deploy.md). |
| `DATA_DIR` | Overrides the console's record directory, normally `app/data/`. Use an absolute path outside Git or an ignored directory. |
| `STELLAR_RPC_URL` | Overrides `https://soroban-testnet.stellar.org`. The network passphrase remains testnet. |

### Generated keys

All keys are disposable. The [server](../app/src/server.ts) uses five of the ten generated identities. The public deployment needs only these five.

| Key | Use |
| --- | --- |
| `OPERATOR_SECRET` | Post the daily beacon and USD/IDR price |
| `RELAYER_SECRET` | Submit transactions and pay fees unless sponsored |
| `AUDITOR_SECRET` | Pass or fail an audit |
| `CLINICIAN_SECRET` | Attest a treatment outcome |
| `ENROLLER_SECRET` | Sign under the restricted enrollment desk rule |

Keep `ADMIN_SECRET` (default admin rule and deployment source), `ISSUER_SECRET` (TUSD issuer), `DONOR_SECRET` (withdraws unspent funds), `KADER_SECRET` and `KADER2_SECRET` (worker accounts) off the public server. Do not share environment files, local patient lists or proving inputs.

### Optional tools

| Variable or file | Purpose |
| --- | --- |
| `relayer/.env` | `make relayer` writes its own `OZ_RELAYER_*` settings, including API credentials and the Redis encryption key. It survives program setup. |
| `.env.cctp` | `make cctp` creates and reuses `CCTP_ARC_SECRET` for the throwaway Arc wallet. |
| `CCTP_AMOUNT` | Set in the shell. Default `5000000` means 5 USDC in six-decimal Arc units. Allow another 0.5 USDC for gas. |
| `CCTP_IRIS_URL` | Attestation service, default `https://iris-api-sandbox.circle.com`. |
| `ZK_MEMORY`, `ZK_MEMORY_SWAP` | Default `6g` per proving step where supported. The Groth16 Docker container has a combined memory and swap limit of `22g`. |
| `ZK_SEGMENT_PO2` | Default `19`. A segment contains up to 2 raised to this power in cycles. Smaller segments trade time for memory. |

## Troubleshooting

Before repeating setup, remember that it replaces keys and the public snapshot. Resolve a temporary service failure first.

| Symptom | What to check |
| --- | --- |
| Wrong Rust version or missing Wasm target | Run `rustup toolchain install` inside the repository. Check `stellar --version` and [CLI requirements](README.md#local-checks). |
| Missing setup, incompatible snapshot or `EnrollmentDeskRefused` | Check the selected deployment and matching key file. An expired or removed desk rule also blocks enrollment. For a fresh local deployment, run `make setup`, restart `make dev` and enroll again. |
| Friendbot errors, HTTP 5xx or `TRY_AGAIN_LATER` | Setup retries funding and transaction submission retries temporary failures. Confirmation polls for up to 120 seconds. Check any returned hash before repeating a write. |
| `preflight queue full; retry later` | The public RPC is busy. The app repeats the simulation for up to 7.5 seconds. If it still fails, try again. Nothing was sent. |
| `txInsufficientBalance`, or fees of tens of XLM | Testnet's contract storage is above the network's target size (`soroban_state_target_size_bytes` in `stellar network settings --network testnet`), which multiplies rent. A transaction's own fee field holds at most about 429 XLM. Above that, [the app](../app/src/stellar.ts) pays through a fee bump from the same account, so the account's balance is the limit. Uploading changed contract code can cost more than the faucet's 10,000 XLM. The code in this repository is already on testnet, paid until about 21 January 2027, so setup does not pay for it again before then. Setup writes the new keys last, so a failed run keeps the old ones. |
| `Total fee ... exceeds the maximum uint32 value` | The optional bridge and private batch scripts do not use the fee bump described above. Wait for the price to fall and repeat the command. |
| Rate fetch failure, `StalePrice` or `PriceOutOfBounds` | The server tries to refresh during a visit challenge. Inspect the rate and service availability. Below roughly 10,000 IDR/USD a visit exceeds the cap. Use a disclosed manual rate if needed. |
| `InsufficientFunds` | Subtract held shares from the token balance. Setup funds a fresh program. |
| `PatientNotEnrolled` | Check the active program and whether the holder revoked the card. |
| `AuthorizationFailed` on a delegated visit | Use the caregiver credential registered for that patient. For origin and hardware issues see the [hardware checklist](hardware-run.md#troubleshooting). |
| `BadBeacon` or `DailyLimit` | A UTC rollover requires a new challenge. A paid patient must wait until the next UTC day (07:00 WIB). |
| `NotSettleable` after the countdown | Ledger time can lag wall time. Wait a few seconds and refresh the payout. |
| Browser missing or connection refused | Install `chromium-headless-shell` through [Playwright](README.md#browser-tests). Connected tests require a running console at `BASE_URL`. |
| Relayer down or visits fail after a reboot | Start Docker, free port 8788 and rerun `make relayer`. Inspect `docker compose -f relayer/docker-compose.yml logs relayer`. A configured but stopped relayer blocks sponsored calls. |
| CCTP stops before or after the burn | Check the script output for missing Arc funds or a connection failure to Circle's sandbox. Preserve the wallet and in-progress record. See [bridge retries](README.md#optional-integrations). |
| Withdrawal fails | Verify the testnet DEX has offers and `testanchor.stellar.org` is reachable. The script rounds down to cents. The recorded anchor flow required 1 to 10 USDC with at most four decimals. |
| Prover errors | Check tools with `~/.risc0/bin/rzup show`. For memory pressure, reduce `ZK_MEMORY` or try `ZK_SEGMENT_PO2=18`. If the UTC day changed, generate a fresh batch. |
| CI warns of a changed Wasm hash or image ID | Compare the build to the relevant snapshot. A source change may need a new demo or batch run before publishing updated evidence. |

## Contract errors

[The client](../app/src/stellar.ts) looks up contract errors in the deployed specification. Check which contract returned a number before interpreting it.

### Care program

[`care_program` source](../contracts/care_program/src/lib.rs) · [Check order](architecture.md#direct-visit)

| Code | Name | Meaning |
|------|------|---------|
| 1 | `KaderNotRegistered` | `visit.kader` (or the bonus kader) is not registered |
| 2 | `PatientNotEnrolled` | No enrollment of the required kind for this handle, or it was revoked |
| 3 | `NonceUsed` | The visit nonce already has a payout record |
| 4 | `BadRpId` | Short authenticator data or RP ID hash different from the deployed hash |
| 5 | `UserNotPresent` | UP flag not set |
| 6 | `BadClientData` | Wrong assertion type or challenge. Check for a modified visit, a different day or a visit tap used for an audit |
| 7 | `CounterNotIncreasing` | Non-zero signature counter did not increase |
| 8 | `InvalidTariff` | Constructor tariff not positive |
| 9 | `InvalidPublicKey` | Enrolled key is not SEC1 uncompressed |
| 10 | `AlreadyEnrolled` | Handle already enrolled with a card or an account |
| 11 | `TransferFailed` | Token transfer failed, for example the kader has no TUSD trustline. Nothing is consumed |
| 12 | `BadBeacon` | The visit does not carry today's beacon, or none was posted today |
| 13 | `DailyLimit` | This patient already had a paid visit today (UTC) |
| 14 | `AuditorNotRegistered` | The auditor is not registered |
| 15 | `PayoutNotFound` | No payout for this visit nonce |
| 16 | `NotSettleable` | The payout is already settled, or its audit window has not ended, or it was not drawn for audit (for `pass_audit`, `fail_audit`) |
| 17 | `AuditWindowClosed` | The audit deadline passed. Call `settle` |
| 18 | `ClinicianNotRegistered` | The clinician is not registered |
| 19 | `BonusAlreadyPaid` | An outcome was already attested for this patient |
| 20 | `NotEligible` | The kader has fewer paid visits with this patient than the policy requires |
| 21 | `PriceUnavailable` | The oracle has no price for the tariff currency, or the conversion failed |
| 22 | `StalePrice` | The oracle price is older than the policy's `max_price_age`, or in the future |
| 23 | `InvalidPolicy` | Constructor policy out of range (shares above 100%, zero window, negative bonus, non-positive visit cap, end date in the past) |
| 24 | `InsufficientFunds` | Program balance minus held shares is below the amount due, or nothing is left to withdraw. Nothing is consumed |
| 25 | `BeaconAlreadyPosted` | The operator already posted today's beacon |
| 26 | `InvalidOutcome` | Outcome code is not 1 (cured) or 2 (treatment completed) |
| 27 | `PriceOutOfBounds` | At the oracle's price the payment would exceed the policy's cap (`max_visit_payout`, `max_bonus_payout`). Nothing is consumed |
| 28 | `ProgramNotEnded` | The donor tried to withdraw before the program's end date |

An invalid signature aborts with a host error, decoded by the app as `InvalidSignature`.

### Exchange rate oracle

The [SEP-40 oracle](../contracts/fx_oracle/src/lib.rs) returns `InvalidPrice` (1) for a zero or negative price. Its constructor rejects more than 30 decimal places with `InvalidDecimals` (2).

### Card and patient accounts

[`card_account`](../contracts/card_account/src/lib.rs) shares codes 4 `BadRpId`, 5 `UserNotPresent`, 6 `BadClientData`, 7 `CounterNotIncreasing`, 9 `InvalidPublicKey` (constructor). The [patient account](../contracts/patient_account/src/lib.rs) has a separate error set.

| Code | Name | Meaning |
|------|------|---------|
| 1 | `NoDelegates` | The authorization entry carries no delegate |
| 2 | `UnknownDelegate` | A delegate is not a registered caregiver of this patient |
| 3 | `ContextNotAllowed` | The account was asked to authorize something other than `record_visit_for` or `pass_audit_for` on its program |

### Grant receiver

See [`grant_receiver`](../contracts/grant_receiver/src/lib.rs).

| Code | Name | Meaning |
|------|------|---------|
| 1 | `InvalidMessage` | The message is too short to hold a burn message with hook data |
| 2 | `HookDataTooShort` | The hook data is shorter than its header or its recipient |
| 3 | `InvalidHookVersion` | The hook data version is not 0 |
| 4 | `NotAGrantAddress` | The recipient is not one of this program's grant addresses (`W...` of the program) |
| 5 | `NoTokensMinted` | The MessageTransmitter minted nothing to the receiver |

Errors from Circle's MessageTransmitter pass through, for example `6000` (`InvalidAttestationLength`) for a malformed attestation.

### Private batch

See [`care_batch`](../contracts/care_batch/src/lib.rs).

| Code | Name | Meaning |
|------|------|---------|
| 1 | `EmptyBatch` | No nullifiers |
| 2 | `TooManyVisits` | More than 16 visits |
| 3 | `KaderNotRegistered` | The kader is not registered in the `care_program` |
| 4 | `UnknownRoot` | The card tree root was never published, or was revoked |
| 5 | `NoBeacon` | The `care_program` has no beacon for today |
| 6 | `NullifierUsed` | A card in the batch was already paid today, or is listed twice |
| 7 | `InvalidProof` | Proof mismatch for the worker, root, RP ID, day, beacon, nullifiers, guest or verifier |
| 8 | `PriceUnavailable` | The `care_program` could not quote the tariff |
| 9 | `InsufficientFunds` | The contract holds less than the batch is worth |
| 10 | `TransferFailed` | Token transfer failed, for example the kader has no trustline |

### Enrollment policy

See [`function_allowlist`](../contracts/function_allowlist/src/lib.rs).

| Code | Name | Meaning |
|------|------|---------|
| 1 | `NotInstalled` | The policy is not installed on this rule of this account |
| 2 | `FunctionNotAllowed` | The call is not to one of the rule's listed functions |
| 3 | `MissingSigner` | Not every signer of the rule signed |
| 4 | `NotAContractCall` | The rule was asked to authorize a contract creation |
| 5 | `EmptyAllowlist` | The rule has no allowed function |

Errors from the OpenZeppelin smart account (3000 to 3018) pass through, for example `3000` (`ContextRuleNotFound`) for a removed rule and `3002` (`UnvalidatedContext`) for a key that is not a signer of the rule it names, or an expired rule.

A refusal inside an account's `__check_auth` reaches the caller as `Error(Auth, InvalidAction)`, with the account's code in the diagnostic events. The console reports it as `AuthorizationFailed`, except for codes 4 to 7, and as `EnrollmentDeskRefused` when the admin account refuses an enrollment.
