# Security self-review

[Documentation](README.md) · [Architecture](architecture.md) · [Error codes](reference.md#contract-errors) · [Testnet evidence](evidence.md)

**Author's review only. No independent audit.** The main risk is accepting a valid signature as evidence that someone received care. A credential can be lent, copied or used by someone else. The demo also allows software credentials and gives every console visitor access to staff actions.

## Scope and method

The author read the implementation against the intended behavior, considered each caller and role, and checked the controls against tests. Scope includes the [seven contracts and shared verifier](../contracts/), [batch statement](../zk/core/src/lib.rs), [guest](../zk/methods/guest/), and the [server, signing clients](../app/src/) and [operations scripts](../app/scripts/) that handle credentials or funds. Third-party libraries, the smart account implementation, its Ed25519 verifier and the proof system have no independent assurance from this review.

| Review area | Findings |
| --- | --- |
| Credential custody, revocation, privacy | [F-01 to F-05](#f-01-credential-presence) |
| Nonces, counters, origins, enrollment | [F-06 to F-09](#f-06-global-nonces) |
| Administration, console and storage | [F-10 to F-12](#f-10-admin-authority) |
| Operator, auditor, clinician and randomness | [F-13 to F-16](#f-13-operator-trust) |
| Caregiver authority | [F-17 to F-19](#f-17-caregiver-presence) |
| Grants, sponsorship, CCTP and private batches | [F-20 to F-23](#f-20-pooled-grants) |
| Resolved issues and regression tests | [R-01 to R-06](#resolved-issues) |

## Controls and tests

The named tests below are in [the care program suite](../contracts/care_program/src/test.rs) unless otherwise linked. The [developer guide](README.md#local-checks) covers running them, including the separate compiled Wasm test.

### Direct visits and replay

- **Ordering and rollback.** `checks_run_in_the_documented_order` combines several faults to check which error wins at each stage of the [visit path](architecture.md#direct-visit). The contract checks the tariff and unreserved funds before recording the payout. An error or panic rolls back changes, including TTL extensions, nonce use and counter updates. See `low_contract_balance_fails_without_consuming_the_nonce` and `a_missing_or_stale_price_pays_nothing_and_keeps_the_nonce`.
- **Submission.** Direct `record_visit` and `settle` require no role signature. A third party submitting an intact visit first still pays the named worker. A copy fails with `NonceUsed`. Changing the worker, service or nonce invalidates the challenge. See `swapping_in_another_registered_kader_fails_with_bad_client_data`.
- **Domain separation.** The challenge is `sha256(contract address XDR || Statement XDR)`. The contract address depends on the network, deployer and salt. The statement is either `Visit(day, visit)` or `Audit(AuditCheck { visit_nonce, auditor })`. Clients simulate `challenge` or `audit_challenge`. Tests include `a_signature_for_one_program_cannot_be_spent_at_another`, `a_visit_must_carry_todays_beacon` and `a_visit_signature_is_bound_to_its_day_even_if_a_beacon_repeats`.
- **Assertion checks.** The [shared verifier](../contracts/webauthn/src/lib.rs) checks at least 37 bytes of authenticator data, the RP ID hash and user presence. It compares the first 80 bytes of client data to the exact `webauthn.get` prefix, 43-character base64url challenge and closing quote. It ignores subsequent fields for parsing but hashes the full byte string. See `client_data_must_carry_exactly_this_challenge`, `webauthn_create_type_fails_with_bad_client_data` and `chrome_style_trailing_key_in_client_data_is_accepted`.
- **P-256.** The host verifies `sha256(authData || sha256(clientDataJSON))`. [Client conversion](../app/src/webauthn.ts) range-checks both signature components and normalizes S. See `a_high_s_signature_is_rejected_so_clients_must_normalize`. Replay detection uses the nonce. The persistent record must be restored after archival and still marks the nonce used (`a_nonce_stays_used_after_its_payout_record_expires`).

### Authority and delegation

Admin calls use the configured admin address. Beacon posting uses the configured operator. Auditor and clinician calls check registration and require authorization from that address. See `non_admin_cannot_register_a_kader`, `non_admin_cannot_enroll_a_card`, `admin_calls_require_the_admin_signature`, `only_the_operator_posts_the_beacon_once_a_day`, `an_audit_tap_must_sign_this_audit_and_come_from_a_registered_auditor` and `a_clinician_attested_outcome_pays_the_bonus_once`.

A handle can have a card or a patient account, never both. The visit and audit paths enforce the enrollment type. The delegated visit binds the account authorization to the visit arguments. A delegated audit requires both the account and auditor. See `a_handle_is_enrolled_with_a_card_or_with_an_account_not_both`, `a_patient_account_authorizes_visits_for_a_patient_without_a_card` and `an_audit_for_an_account_patient_needs_the_accounts_authorization`.

The [patient account tests](../contracts/patient_account/src/test.rs) cover the allowed contract and functions, missing or unregistered delegates, and admin-only changes. CAP-71 delegates authorization of the same payload. The delegate list itself is outside that payload. The account requires at least one registered delegate and checks every supplied delegate. Removing the sole delegate leaves an invalid entry. Adding a delegate requires its authorization. The [card account tests](../contracts/card_account/src/test.rs) cover the assertion and payload binding. Delegated calls carry a host authorization nonce as well as the visit nonce. See the [failed delegated replay](evidence.md#caregiver-delegation).

### Balances and storage

The contract subtracts `Reserved` before spending on a visit or bonus. A hold can move from `Open` to `Released` or `Failed` once. Settlement requires ledger time strictly after the deadline. The [settlement table](architecture.md#pricing-and-settlement) describes who can act. Tests include `held_funds_are_not_spent_on_new_visits`, `split_payout_holds_the_rest_until_the_window_ends` and `an_expired_audit_returns_the_held_share_to_the_program`.

The [oracle client](../contracts/care_program/src/oracle.rs) reads SEP-40 `lastprice` and `decimals`, checks freshness and uses checked `i128` operations with floor division. The constructor validates positive tariff and visit cap, nonnegative bonus and bonus cap, nonzero price age and window, shares at most 10,000 basis points and an end date in the future. Release builds enable overflow checks. See `constructor_rejects_shares_above_one_hundred_percent` and `constructor_rejects_a_zero_tariff`. Oracle, token decimal and balance reads precede payment effects. The token transfer follows the state updates. The design relies on Soroban's reentrancy restrictions.

The `DataKey` enum separates storage keys. The following are ledger-based extension targets for the demo policy, assuming 17,280 ledgers per day. See `record_visit_extends_ttls`.

| Entry | Time to live |
| --- | --- |
| Contract instance | Extend to 30 days at a 7-day threshold |
| Worker and patient records | Extend to 120 days at a 30-day threshold on registration or enrollment and visit access |
| Per-worker visit count | Extend to 60 days at a 30-day threshold on visits |
| Payout | 30 days plus the audit window, then eligible for archival |
| Beacon and patient daily marker | Temporary, two days |

## Findings

### F-01 Credential presence

**High, partially mitigated.** A worker holding a patient's card can sign without a visit. A patient can also cooperate in a false claim. An unpredictable daily beacon, a per-handle daily limit and split payment restrict the timing and amount. A sampled audit checks a second assertion. Its value depends on an auditor seeing the right person hold the card. A clinician separately controls the outcome bonus.

### F-02 Missing revocation

**Medium, resolved in the contract.** The admin can call `revoke_patient`, `remove_kader`, `remove_auditor` and `remove_clinician`. Each emits an event and takes effect in the same ledger. A revoked card or patient account cannot sign visits or audits. The desk can enroll a replacement under the same handle, which keeps its daily limit, visit counts and one-time bonus. Shares held for a removed worker's past visits still settle. See `a_revoked_card_cannot_sign_and_its_replacement_keeps_the_handles_limits`, `a_revoked_patient_account_cannot_authorize_visits`, `removed_staff_lose_their_role_and_held_shares_still_settle` and `only_the_admin_revokes_and_removes`.

Some limits remain. Only the program holder can revoke, using the [admin command](README.md#program-administration), so a lost card stays valid until the holder acts. The desk key cannot revoke, because a stolen one could then lock out every patient. The console enrolls a replacement card as a new patient. The operator is fixed at deployment.

### F-03 Locked funds

**Medium, resolved for the program contract.** Deployment fixes a donor address and an end date in the policy. From that date the donor alone can call `withdraw_unspent`, which sends the balance minus held shares. Shares still held settle as usual. If a late audit fails, the donor can collect the returned share with a second call. See `only_the_donor_withdraws_unspent_funds_and_only_after_the_end_date` and `a_held_share_that_fails_its_audit_after_the_end_goes_back_to_the_donor`.

Neither value can change later, so a lost donor key still locks the funds. The program accepts visits after the end date while it has funds. One donor address stands for every grant in the pool (see [F-20](#f-20-pooled-grants)). [`care_batch`](../contracts/care_batch/src/lib.rs) and [`grant_receiver`](../contracts/grant_receiver/src/lib.rs) have no withdrawal.

### F-04 Public linkage

**Medium, partially mitigated.** The `visit_paid` topics include patient and worker identifiers. Arguments and events reveal service codes, timing and outcomes. Even pseudonymous participation in a TB program can be sensitive. Removing handles from topics and rotating them by episode could reduce linkage. Public arguments still need consideration.

The [batch experiment](architecture.md#private-batches) omits individual identifiers. Its nullifier is a tagged hash of the contract, a secret 32-byte salt and the day. A public observer still sees the worker, timing, root and number of visits. The [experiment script](../app/scripts/zk.ts) checks the paid envelope, result, metadata and events for card keys, salts, nonces and tap data. This byte search is a limited check. Enroll a patient in only one mode to avoid paying in both.

### F-05 Multiple assertions

**Low, resolved for a single handle.** A single NFC hold could yield more than one assertion. `one_paid_visit_per_patient_per_day` covers the daily limit across workers. The limit applies per handle and does not prevent duplicate enrollment under other handles.

### F-06 Global nonces

**Low, open.** `Payout` uses the nonce alone. A failed transaction may expose a still-unused nonce. A different enrolled credential can consume it on another valid visit, blocking the original claim without redirecting it. A fresh tap recovers the visit. Consider namespacing by patient or challenge.

### F-07 Counter ordering

**Low, accepted.** A higher counter submitted first invalidates an older nonzero counter from the same credential. The verifier accepts zero for counterless keys, which provide no counter-based clone signal.

### F-08 Browser origin

**Low, accepted.** The contract checks the RP ID hash. The console also checks `origin` and returns `OriginMismatch` on mismatch. Neither enforces `crossOrigin`. Direct contract submissions bypass the console's origin check. Origins sharing the RP ID still require a valid signature.

### F-09 Enrollment validation

**Low, open.** The contract requires a 65-byte key with the uncompressed prefix `0x04`. An invalid curve point makes that enrollment unusable. Enrollment requests no attestation and does not exclude synchronized credentials. A device-bound program should assess key validation, attestation and the WebAuthn backup eligibility flag.

### F-10 Admin authority

**Informational, partially mitigated.** The program fixes its admin account at deployment. The [account's default rule](../app/src/smartaccount.ts) has a single Ed25519 signer with full control over roles, rules, caregivers and account upgrades. The program has no upgrade entry point. A threshold policy across independent holders would reduce reliance on one key.

A separate desk rule permits only enrollment until its expiry. A stolen desk key can still create many handles. The [allowlist policy](../contracts/function_allowlist/src/lib.rs) verifies every required signer because a rule with policies relies on those policies for signer checks. See [`every_signer_of_the_rule_must_sign`](../contracts/function_allowlist/src/test.rs) and the [testnet rule checks](evidence.md#programs-and-roles).

### F-11 Console access

**Informational, demo only.** The [server](../app/src/server.ts) has no login and signs for the desk, operator, relayer, auditor and clinician. Locally, the same environment file also holds the program holder's key, though the console never uses it to sign. The default bind address is loopback. The [hosted configuration](deploy.md) supplies just the five operational keys. Anyone who can reach the console can use those staff functions. Address limits, a request budget and a queue do not provide role separation. A field deployment would need separate signing devices and access controls.

A [test card](../web/src/testcard.ts) signs with a browser key. The browser supplies the test-card label. The server cannot certify that the credential came from a physical device. A program issuing hardware could verify attestation at enrollment.

### F-12 Storage growth

**Informational, ongoing.** Each paid visit adds a persistent payout entry. The relayer pays rent with the transaction fee. Historical fees fell from 10,080,785 stroops with a 120-day used-nonce entry in the first implementation to [3,087,392 stroops](evidence.md#network-fees) on the recorded public visit. Archival limits active rent, but records still accumulate and restoration can cost fees.

### F-13 Operator trust

**Medium, partially mitigated.** The operator has no direct spending authority. Withholding the beacon halts visits. Disclosing it early enables signing for that day ahead of publication. Day binding prevents reuse on other days.

An incorrect fresh price affects payments. The upper caps limit overpayment and the freshness check rejects stale or future prices. There is no configured minimum beyond a positive converted amount. Consider a lower bound and an independent IDR feed. The demo's third-party quote uses EUR.

### F-14 Auditor trust

**Medium, accepted.** A registered auditor can fail any open selected payout without a tap, including after the deadline. The auditor cannot collect the returned reserve. Passage requires an additional credential signature, but a colluding worker with the card could supply it. Consider independently assigning auditors, requiring reason codes for failures and reviewing results by auditor.

### F-15 Clinician trust

**Medium, accepted.** A clinician can attest a false outcome for an enrolled patient and a registered worker with enough paid visits. Patients enrolled through a caregiver count too. The bonus is capped and payable once per patient. The contract does not require an audit to have passed. Consider a separate patient confirmation and a facility record check.

### F-16 Audit randomness

**Low, accepted.** The execution-time ledger PRNG keeps the final draw out of simulation. Validators can influence the seed. The design does not cover validator collusion with a worker. See [R-02](#r-02-audit-selection) for the narrower retry issue.

### F-17 Caregiver presence

**Medium, design limitation.** A caregiver signature cannot establish the patient's presence. A caregiver and worker could falsely report a visit together, including the audit. Limit delegation to patients who need it. Consider requiring multiple caregivers or independent evidence of outcomes.

### F-18 Caregiver changes

**Medium, open.** The program admin controls [patient account](../contracts/patient_account/src/lib.rs) caregiver membership. The desk's enrollment rule cannot make changes, but the default signer can add a credential they control. Changes emit `caregiver_added` and `caregiver_removed`. Possible safeguards include a separate administrator, confirmation by a current caregiver or a delay before additions take effect.

### F-19 Card account scope

**Low, accepted.** [`card_account.__check_auth`](../contracts/card_account/src/lib.rs) verifies the signed payload without restricting call contexts. The patient account imposes the restrictions in this design. The card account is a delegate with no funds or other roles. Reusing it for unrelated authority would change the risk.

### F-20 Pooled grants

**Informational, accepted.** A grant ID appears in a transfer event. The program maintains one balance. [Off-chain totals](../app/src/grants.ts) cover available RPC events, which have limited retention. Long-term reporting would need an indexer or archive. A restricted grant would also need per-grant balances and an explicit charge against a grant for each payout.

### F-21 Fee sponsorship

**Informational, demo only.** [Relayer setup](../app/scripts/relayer.ts) registers a plain signer through the API. Redis stores the key encrypted using `OZ_RELAYER_STORAGE_KEY`. The local `relayer/.env` holds the signing secret and API credentials. The port is loopback-only. API access can spend fee funds on signed transactions up to the configured 1 XLM per fee bump. The account holds no program role. A hosted sponsor would need a managed signer, transaction restrictions and balance monitoring.

### F-22 Destination caller

**Low, mitigated in the script.** [The CCTP client](../app/src/cctp.ts) sets the receiver as mint recipient and destination caller. Omitting the caller can let a message mint to the receiver without running the forwarding step, leaving funds stranded. The [receiver](../contracts/grant_receiver/src/lib.rs) forwards only the amount minted during its own call and only to this program's grant addresses. A recovery operation would require a design change. See the [receiver tests](../contracts/grant_receiver/src/test.rs).

### F-23 Private batches

**Medium, trust assumptions.** The batch contract pays the full tariff and omits the possession audit and outcome bonus. Keep experimental funding small.

- The admin controls the card tree. A fabricated entry or the same key enrolled twice with distinct salts can represent additional payable visits. The public root cannot establish correct enrollment.
- The prover sees credentials, salts and taps. It knows which entries are present. The guest checks their signatures, membership and duplicate nullifiers. The contract reconstructs the journal with the worker, day, beacon and other public inputs and checks for previously spent nullifiers. See the [guest statement tests](../zk/core/src/test.rs) and [contract tests](../contracts/care_batch/src/test.rs).
- The [Nethermind verifier](https://github.com/NethermindEth/stellar-risc0-verifier) is unaudited. The contract calls it directly without the router or emergency stop. It cannot replace the verifier in place. The admin can revoke every active root to halt payments. See [R-05](#r-05-verifier-parameters).

## Resolved issues

### R-01 Token error ambiguity

An underfunded Stellar Asset Contract returned code 10, which the client interpreted as `AlreadyEnrolled` under the program's spec. The program now maps token transfer failures through `try_transfer` to `TransferFailed` (#11) with rollback. The [client](../app/src/stellar.ts) decodes program errors using the deployed spec.

### R-02 Audit selection

In an early testnet run, all seven visits escaped selection at a configured 50% rate. The selected status took four more encoded bytes than the unselected status. Simulation could therefore allocate too few resources for an execution that selected a visit. A failure rolled back the nonce, allowing retries. The original return value also exposed the draw to wrapping contracts.

Every visit now draws and stores a fixed-size boolean. Neither `record_visit` nor `get_payout` returns the decision. The `visit_paid` event communicates it off-chain. The tests `the_audit_draw_is_hidden_from_callers_and_costs_the_same_either_way` and `the_audit_draw_costs_the_same_in_the_built_wasm` compare metering, including CPU instructions in compiled Wasm.

### R-03 Excessive quotes

A very low USD/IDR rate could previously turn one visit into a claim on the entire balance. The program now applies separate visit and bonus caps in token units. See `a_wrong_price_cannot_push_a_payment_above_the_cap` and the [recorded price check](evidence.md#visit-and-audit).

### R-04 Nonce lifetime

An intermediate version deployed on testnet used two-day temporary nonce markers with longer-lived payout records. Reusing a nonce could overwrite an unsettled payout and strand its reserve. That version was replaced the same day. The persistent payout itself now marks the nonce as used.

### R-05 Verifier parameters

The [November](https://github.com/risc0/risc0/security/advisories/GHSA-g6qg-9j8p-7j87) and [December 2026](https://github.com/risc0/risc0/security/advisories/GHSA-2hwm-f3w3-mqh4) RISC Zero advisories affected the trustworthiness of older proofs. The upstream verifier revision selected for the experiment bundled 3.0.0 parameters. Using them could allow payments to registered workers for false batches.

[The build script](../app/scripts/zk.ts) checks out the [recorded revision](../deployments/zk-testnet.json), pins `ethnum` to 1.5.3 and substitutes [RISC Zero 3.2.0 parameters](../zk/verifier/parameters.json). The control root, BN254 control ID and verifying key come from `risc0-circuit-recursion` 4.2.0 and `risc0-groth16` 3.0.7. The script checks the deployed selector against `0x2f34b762`. The prover checks the seal selector as well. Keep the verifier, prover and guest version aligned.

### R-06 Caregiver outcome bonus

`attest_outcome` looked only for a direct card record. A patient enrolled through a caregiver failed with `PatientNotEnrolled`, so their worker could never receive the bonus. The console listed those patients under **Outcomes** all the same. The contract now accepts both kinds of enrollment. See `a_patient_enrolled_through_a_caregiver_earns_the_outcome_bonus_once`.

## Operational safeguards

- [Anchor sign-in](../app/src/anchor.ts) uses `WebAuth.readChallengeTx` with the signing key from the anchor's stellar.toml, the testnet passphrase and expected domains. It checks the client account before signing. The SEP-10 challenge uses sequence zero and manage-data operations. The token stays in memory. The [browser script](../app/scripts/offramp.ts) uses fictional details.
- The [local and hosted settings](reference.md#generated-keys) separate secrets from public deployment records. Keep existing secret files owner-only and review snapshots before committing.
- The console reads the audit draw from the transaction event and waits ten seconds past the displayed deadline before enabling settlement to allow for ledger lag.
