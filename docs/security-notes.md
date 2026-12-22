# Security notes: care_program self-review

Scope: `contracts/care_program/src/` (`lib.rs`, `webauthn.rs`, `oracle.rs`), `contracts/webauthn/` (the assertion checks and base64url, shared), `contracts/card_account/`, `contracts/patient_account/`, `contracts/grant_receiver/`, `contracts/function_allowlist/`, `contracts/care_batch/` and `contracts/fx_oracle/`, the batch statement proven for `care_batch` (`zk/core`, `zk/methods/guest`), plus the off-chain pieces that hold keys (`app/src/server.ts`, `app/src/delegation.ts`, `app/src/smartaccount.ts`, `app/src/anchor.ts`, `app/src/ozrelayer.ts`, `app/src/cctp.ts`, `app/src/operator.ts`, `app/scripts/setup.ts`, `app/scripts/relayer.ts`, `app/scripts/cctp.ts`, `app/scripts/offramp.ts`, `app/src/zk.ts`, `app/scripts/zk.ts`). This is a self-review by the author, written the way an external audit report would be. It is not an independent audit.

Method: line-by-line reading against the specification, a threat model per caller and per role, and the unit tests: 50 in `contracts/care_program/src/test.rs` plus one against the built Wasm, 5 in `card_account`, 5 in `patient_account`, 4 in `grant_receiver`, 6 in `function_allowlist`, 8 in `care_batch`, 8 in `zk/core`. Each claim marked "tested" has a named test.

## Summary

| ID | Finding | Severity | Status |
|----|---------|----------|--------|
| F-01 | A tap proves the card was present, not that care happened | High (design) | Mitigated in part: beacon, daily limit, audit lottery, split payouts, outcome bonus are built |
| F-02 | Lost or stolen cards and departed kaders or auditors cannot be revoked | Medium | Open, roadmap |
| F-03 | Program funds cannot be withdrawn or reassigned | Medium | Open, roadmap |
| F-04 | Patient handle and kader are publicly linkable on-chain | Medium (privacy) | Mitigated in part: `care_batch` pays proven batches that name no patient |
| F-05 | One NFC hold may yield more than one assertion | Low | Resolved: one paid visit per patient per day |
| F-06 | Global nonce namespace lets a card holder block an unpaid visit | Low | Open |
| F-07 | Counter ordering lets a holder of two assertions void the older one | Low | Accepted |
| F-08 | `origin` and `crossOrigin` are not checked on-chain | Low | Accepted, checked off-chain |
| F-09 | Enrollment accepts any 65-byte key starting with 0x04 and synced passkeys | Low | Open |
| F-10 | The program's admin is a smart account whose default rule is one key | Informational | Mitigated in part: the console's key can only enroll |
| F-11 | Console server is unauthenticated and holds the operational keys | Informational (dev tool) | Bound to 127.0.0.1 |
| F-12 | Payout records accumulate and carry rent | Informational | Bounded TTL |
| F-13 | The operator is trusted for the beacon and the rupiah price | Medium (trust) | Mitigated in part: price caps, day binding |
| F-14 | An auditor alone can fail any drawn audit; an auditor and kader together can pass one | Medium (trust) | Acknowledged |
| F-15 | A clinician and a kader together can claim an outcome bonus | Medium (trust) | Acknowledged |
| F-16 | The audit draw uses the ledger PRNG | Low | Accepted |
| F-17 | For a patient enrolled through a caregiver, the caregiver's tap stands in for the patient's | Medium (design) | Acknowledged |
| F-18 | The admin can change an enrolled patient's caregivers | Medium (trust) | Open |
| F-19 | A `card_account` authorizes whatever payload its card signs | Low | Accepted |
| F-20 | Grant deposits are pooled; per-grant totals are off-chain accounting | Informational | Accepted |
| F-21 | The OpenZeppelin Relayer holds a hot key and pays any transaction the console sends it | Informational (dev tool) | Bound to 127.0.0.1 |
| F-22 | USDC can stay in `grant_receiver` if a burn does not name it as destination caller | Low | Documented; the script always sets it |
| F-23 | Privacy mode has no audit lottery, and trusts the card tree, the prover's host and unaudited third-party code | Medium (trust) | Acknowledged |
| R-01 | Token error codes aliased contract error codes | Fixed during development | `TransferFailed` (code 11) |
| R-02 | The audit draw could be retried until it came out "not drawn" | Fixed during development | Draw hidden and cost-neutral |
| R-03 | A wrong oracle price could pay the whole program out in one visit | Fixed during development | `PriceOutOfBounds` (code 27) |
| R-04 | A reused nonce could overwrite an unsettled payout | Fixed during development | Payout record marks the nonce used |
| R-05 | The published Stellar verifier accepts forged RISC Zero proofs | Fixed during development | Verifier built with RISC Zero 3.2.0's parameters |

## What was checked and holds

**Check ordering.** `record_visit` runs its checks in the documented order, each failing with its own code: kader registered (1), patient enrolled (2), nonce unused (3), today's beacon (12), no paid visit for this patient today (13), RP ID (4), user present (5), client data (6), counter (7), signature (host error), then the tariff at a fresh oracle price within the cap (21, 22, 27) and enough unreserved funds (24). `checks_run_in_the_documented_order` builds payloads with several faults at once and asserts that the earliest check wins at every step. All checks are reads. Effects come after the last check, and the token transfer comes last.

**Rollback.** Every failure path either returns `Err` or panics. Both roll back every write in the invocation. `low_contract_balance_fails_without_consuming_the_nonce` and `a_missing_or_stale_price_pays_nothing_and_keeps_the_nonce` show that the nonce stays unused and the counter unchanged, and that the same signed payload pays once the cause is fixed.

**Authorization.** Each role function loads its role from storage and calls `require_auth` on the address. None trusts a caller-supplied role.

- **Admin:** `register_kader`, `register_auditor`, `register_clinician`, `enroll`, `enroll_account` (tested: `non_admin_cannot_register_a_kader`, `non_admin_cannot_enroll_a_card`, `admin_calls_require_the_admin_signature`).
- **Operator:** `post_beacon`, once per day (`only_the_operator_posts_the_beacon_once_a_day`).
- **Registered auditor:** `pass_audit`, `fail_audit` (`an_audit_tap_must_sign_this_audit_and_come_from_a_registered_auditor`).
- **Registered clinician:** `attest_outcome` (`a_clinician_attested_outcome_pays_the_bonus_once`).

`record_visit` and `settle` have no `require_auth` by design. The happy-path test asserts `env.auths()` is empty after a payment.

**What an arbitrary caller of `record_visit` can do.** Anyone can submit. Without a valid signature from an enrolled card over the exact visit, on the day it was signed, every path fails. With a valid signed payload, a third party can only cause the outcome the card signed: the payee is `visit.kader`, which is inside the signed challenge (`swapping_in_another_registered_kader_fails_with_bad_client_data`), and the amount comes from the policy and the oracle, not the caller. Front-running a relayer pays the same kader and makes the relayer's copy fail with `NonceUsed`.

**What an arbitrary caller of `settle` can do.** Only finish a payout whose window has ended, with the outcome the contract stored: pay the held share to the kader if the visit was not drawn, return it to the program if it was drawn and nobody passed the audit. Settling early fails with `NotSettleable` (`split_payout_holds_the_rest_until_the_window_ends`, `an_expired_audit_returns_the_held_share_to_the_program`).

**Challenge binding.** The challenge is `sha256(contract address XDR || Statement XDR)`, where `Statement` is `Visit(day, visit)` or `Audit(AuditCheck {visit_nonce, auditor})`.

- The contract address is derived from the network ID, deployer and salt, so a signature cannot be spent at another program or on another network (`a_signature_for_one_program_cannot_be_spent_at_another`).
- The enum tag stops a visit tap from passing as an audit tap, and the reverse.
- The UTC day inside `Visit` makes a signature worthless on any other day, even if an operator posts the same beacon value twice (`a_visit_signature_is_bound_to_its_day_even_if_a_beacon_repeats`).

Clients obtain challenges by simulating `challenge(visit)` and `audit_challenge(nonce, auditor)`, so they never re-encode the structs.

**Daily beacon.** The visit must carry the beacon the operator posted today, and that value is random and unknown before it is posted, so a card cannot sign visits for a later day in advance (`a_visit_must_carry_todays_beacon`). The beacon lives in temporary storage for two days.

**clientDataJSON parsing.** The contract does not parse JSON. It compares the first 80 bytes against `{"type":"webauthn.get","challenge":"` + 43-char base64url challenge + `"`, then ignores the rest. This accepts what browsers emit and fails closed on anything else (tested: `client_data_must_carry_exactly_this_challenge`, `webauthn_create_type_fails_with_bad_client_data`, `chrome_style_trailing_key_in_client_data_is_accepted`).

**Signature.** The host's `secp256r1_verify` checks the signature over `sha256(authData || sha256(clientDataJSON))` and rejects high-S values (`a_high_s_signature_is_rejected_so_clients_must_normalize`). Replay protection is keyed on the nonce, not the signature bytes.

**Delegation.** A patient who cannot tap is enrolled with `enroll_account`: the handle maps to a `patient_account` contract instead of a card key. A handle holds one or the other, never both, and each path refuses the other kind of patient (`a_handle_is_enrolled_with_a_card_or_with_an_account_not_both`). `record_visit_for` runs the same checks as `record_visit` up to the daily limit, then calls `require_auth` on the patient's account with the visit as the argument, so an authorization for one visit does not pay a different kader (`a_patient_account_authorizes_visits_for_a_patient_without_a_card`). `pass_audit_for` needs both the auditor's and the account's authorization (`an_audit_for_an_account_patient_needs_the_accounts_authorization`). The account itself checks no signature. Its `__check_auth` refuses any context other than `record_visit_for` or `pass_audit_for` on its own program, refuses an entry without delegates, refuses any delegate that is not a registered caregiver, and then has the host run each delegate's own `__check_auth` over the same payload (CAP-71, `delegate_auth`) (`patient_account` tests: `a_registered_caregiver_authorizes_a_visit_by_delegation`, `an_unregistered_delegate_is_refused`, `an_entry_without_delegates_is_refused`, `the_account_authorizes_nothing_but_visits_and_audits_on_its_program`, `only_the_admin_changes_caregivers`). A caregiver's `card_account` checks one WebAuthn assertion whose challenge is that payload, with the same checks as a card visit: RP ID, user presence, client data type and challenge, counter, P-256 signature (`card_account` tests). The delegate list is not part of the signed payload, so a submitter can drop delegates. With one required caregiver, dropping it leaves none, and the account refuses. A submitter cannot add a delegate without that delegate's signature. The payload carries the host's authorization nonce, and the visit carries its own nonce, so a delegated visit cannot be replayed (on-chain in `make demo`).

**Replay protection.** A paid visit writes `Payout(nonce)`, a persistent entry. Its existence is what marks the nonce used. A persistent entry whose TTL ends is archived, not deleted, and a transaction that touches it must restore it first, after which it still exists. So a nonce stays used after its payout record's TTL ends (`a_nonce_stays_used_after_its_payout_record_expires`).

**Split payouts and held funds.** The upfront share is paid at once and the rest is added to `Reserved`. New visits and bonuses can only spend the balance minus `Reserved` (`held_funds_are_not_spent_on_new_visits`). A held share leaves `Reserved` exactly once: released to the kader by `pass_audit` or `settle`, or returned to the program by `fail_audit` or `settle`. The payout status moves from `Open` to `Released` or `Failed` and never back.

**Oracle.** `oracle.rs` reads `lastprice` and `decimals` from a SEP-40 contract (Reflector-compatible types).

- A missing or non-positive price fails with `PriceUnavailable`.
- A price older than `max_price_age`, or dated in the future, fails with `StalePrice` (`a_missing_or_stale_price_pays_nothing_and_keeps_the_nonce`).
- The conversion uses checked `i128` arithmetic and rounds down.
- The result must also be at most the policy's cap for that payment (R-03).

**Storage keys.** One `#[contracttype]` enum, `DataKey`, holds every key. Variant names are distinct, so no two logical entries can share a ledger key.

**TTLs.** Tested by `record_visit_extends_ttls`.

| Entry | TTL |
|-------|-----|
| Instance | Extended (threshold 7 days, to 30 days) on every write and every `record_visit` |
| Kader, patient | Extended (threshold 30 days, to 120 days) when written and when read by `record_visit` |
| Visit counter | 60 days, extended on each visit |
| Payout record | 30 days plus its audit window |
| Beacon, per-patient daily entry | Temporary, two days, which covers the day they are for |

**Arithmetic.** Shares use basis points on `i128`. The constructor rejects shares above 100%, a zero window, a zero price age, negative bonuses and a non-positive visit cap (`constructor_rejects_shares_above_one_hundred_percent`, `constructor_rejects_a_zero_tariff`). The release profile keeps `overflow-checks = true`.

**Reentrancy.** External calls are the oracle reads (before any effect), the token's `decimals` and `balance` reads, and the token transfer, made after all effects. The Soroban host forbids re-entering a contract.

## Findings

### F-01 A tap proves the card was present, not that care happened (High, design)

The contract verifies that the enrolled card signed this visit today. It cannot know who held the card or whether a visit took place. A kader who keeps a patient's card, or a patient who sells taps, defeats the scheme.

Built mitigations, on testnet:

- **Daily beacon:** a card cannot sign visits ahead of the day.
- **One paid visit per patient per day:** a kept card yields at most one payment a day.
- **Split payout with an audit lottery:** part of each payment waits for the audit window. A share of visits, drawn on-chain, needs a second tap of the same card in front of a registered auditor.
- **Outcome bonus:** part of the reward depends on a clinician-attested outcome.

The residual risk is process, not code. An audit only means something if the auditor sees the patient hold the card. A kader who keeps the card can tap it for a careless or colluding auditor (F-14).

### F-02 No revocation of cards, kaders or other roles (Medium)

There is no function to deregister a kader, auditor or clinician, or to revoke a card. A lost card keeps signing valid visits, at most one paid visit a day. A kader who leaves the program stays payable. Recommendation: admin-gated `revoke_patient(handle)` and `remove_role(address)` with events, checked where each role is checked.

### F-03 Program funds cannot be withdrawn (Medium)

No function moves tokens out except payments to kaders. Failed audits return held shares to the program, not to the donor. Unspent funds are locked if the program ends, the token is migrated, or the admin key is lost. Recommendation: a donor-controlled (not admin-controlled) `sweep` after a program end date.

### F-04 Public linkage of patient handle and kader (Medium, privacy)

`visit_paid` events put `kader` and `patient` (the handle) in topics, and transaction arguments carry the same data, as do audit and outcome calls. No name or ID number is on-chain, but anyone can count visits per handle and see which kader serves which handle and when. An `attest_outcome` call reveals that a handle finished TB treatment. Recommendations: rotate handles per treatment episode, and keep the handle out of event topics.

`care_batch` is a second way to pay, without a patient on-chain. A kader's visits of one day are proven together with RISC Zero, and the contract sees the kader, the day, the number of visits, the card tree's root and one nullifier per visit. A nullifier is `sha256(tag || contract || salt || day)`, where the salt is 32 random bytes the program keeps for each card. Without the salt nobody can connect a nullifier to a card's key, or two days' nullifiers to each other. `make zk` searches the paid transaction's envelope, result, metadata and events for the cards' keys, salts, nonces and signed data, and finds none.

What stays visible in this mode: which kader worked on which day, how many visits they made, and when the batch was submitted. A card enrolled in both modes can be paid once in each on the same day, so a program should enroll a patient in one of them.

### F-05 One NFC hold may yield more than one assertion (Low, resolved)

A malicious kader app could request several assertions with different nonces during one hold. `record_visit` now pays at most one visit per patient handle per UTC day, whichever kader submits it (`one_paid_visit_per_patient_per_day`). Extra assertions fail with `DailyLimit`.

### F-06 Global nonce namespace allows blocking an unpaid visit (Low)

`Payout` is keyed by nonce alone. If a visit's transaction fails after reaching the network, its nonce becomes public while still unused. Someone with a tap from any enrolled card can pay a different visit with that nonce, and the original visit can never pay (`NonceUsed`). It needs a real card tap and only blocks, never redirects, funds. The kader can ask the patient for a new tap. Recommendation: key payouts by `(patient, nonce)` or by the challenge hash.

### F-07 Counter ordering (Low, accepted)

If someone holds two signed assertions from the same card, with counters 5 and 6, submitting 6 first makes 5 fail with `CounterNotIncreasing`. A counter of 0 is always accepted, as specified, so cards without counters get no clone detection.

### F-08 Origin not checked on-chain (Low, accepted)

The contract binds assertions to the RP ID through `rpIdHash`. It does not check `origin` or `crossOrigin` in `clientDataJSON`. Another origin allowed to use the same RP ID could request a signature, but it would still need a physical tap of the enrolled card. The relayer server rejects assertions whose `origin` differs from its configured `ORIGIN` (`OriginMismatch`).

### F-09 Enrollment input validation (Low)

`enroll` checks only that the key starts with `0x04`. An off-curve key makes every visit for that handle fail at the signature check, a self-inflicted denial of service by the admin. Nothing rejects synced (backup-eligible) passkeys, which can be copied to other devices. Recommendation: reject authenticatorData with the BE flag (0x08) set if only device-bound cards are wanted.

### F-10 The program's admin is a smart account whose default rule is one key (Informational)

The program's admin is fixed at deploy time. `make setup` makes it an OpenZeppelin smart account: stellar-accounts 0.8.0, the build Smart Account Kit deploys on testnet. The account has two rules:

- The default rule needs the admin key. It registers kaders, auditors and clinicians, manages rules, and is the admin of every patient account (F-18).
- The enrollment desk rule is scoped to this program and holds a second key. That key may call `enroll` and `enroll_account` and nothing else, for 30 days. The function list is enforced by this repo's `function_allowlist` policy.

The console server uses only the desk key (F-11). `make demo` checks on testnet that the desk key is refused for `register_kader`, both under its own rule and under the default rule. It also checks that a rule the admin key removes stops working.

What remains:

- A leaked desk key still lets an attacker enroll their own card until the rule is removed or expires. With a registered kader, they could then take at most one visit per enrolled handle per day, each capped by `max_visit_payout`.
- A leaked admin key gives every admin power, including adding rules and signers. A threshold over several holders' keys (OpenZeppelin's `simple_threshold` policy) would remove that single point. This repo uses one key.
- A rule that has policies leaves the signer check to its policies, so `function_allowlist` requires every signer of the rule itself (`every_signer_of_the_rule_must_sign`). The smart account, its Ed25519 verifier and Smart Account Kit are OpenZeppelin's and Stellar's code and were not reviewed here.
- The smart account can be upgraded under its default rule. The program has no upgrade function, so donors know its rules cannot change under them.

### F-11 Console server (Informational, development tool)

The Hono server has no authentication. It uses the enrollment desk, operator, relayer, auditor and clinician keys from `.env`, and never reads the admin key. In this local setup the admin key still sits in the same `.env`; in a deployment it would stay with the program holder. The server binds to `127.0.0.1` by default. With `HOST=0.0.0.0`, anyone who reaches it can enroll cards, fail audits and attest outcomes, but not register a kader, auditor or clinician.

That is also true of a console hosted as in [deploy.md](deploy.md). It holds test tokens only, gets the five keys it uses and not the admin's, issuer's or kaders', and has its own contracts. On a public origin it limits requests per address and transactions per day, and it sends transactions one at a time, because concurrent requests would reuse the relayer's sequence number and overwrite each other's list entries. The limits slow abuse down; many addresses get around them.

The console also offers a test card: a P-256 key that the visitor's browser makes and keeps in local storage, for people without a FIDO2 card. The contract accepts whatever public key the enrollment desk enrolls and cannot tell a software key from a card, because registration asks for no attestation. The console marks such patients from what the browser reports, so the mark is a label and not a check. A real program would enroll only cards it hands out, and could verify their attestation at the desk.

In a real program each role signs on its own device: the auditor's and clinician's keys never sit next to the relayer.

### F-12 Storage growth (Informational)

Each paid visit writes one persistent payout record that lives 30 days plus the audit window, then is archived. Archived records cost nothing until restored. The relayer pays the rent inside the visit's fee. Measured on testnet: a paid visit was charged 3,087,392 stroops (0.309 XLM) with these TTLs, on the deployment in the README. The first version of this contract kept every used nonce for 120 days, and a paid visit cost 10,080,785 stroops.

### F-13 The operator is trusted for the beacon and the price (Medium, trust)

The operator key posts the daily beacon and, on `fx_oracle`, the USD/IDR price. It has no access to funds.

- **Beacon.** The operator can withhold it, which stops all visits that day. It can also reveal the beacon to a kader before posting it, which allows pre-signing for that one day only, because a visit is bound to its day.
- **Price.** A wrong price changes what each visit pays in TUSD. Too low a rupiah price pays more: this is bounded by `max_visit_payout` and `max_bonus_payout` (R-03). Too high a rupiah price pays kaders less, and nothing bounds it below. `max_price_age` stops a stale price but not a wrong fresh one.

Recommendations: a lower bound per payment as well. Also read a decentralized feed where one exists. The same contract already reads Reflector's SEP-40 FX feed: `make demo` checks this, but Reflector's testnet FX feed has no IDR.

### F-14 Auditor trust (Medium, trust)

A registered auditor can call `fail_audit` on any drawn visit whose payout is still open, without any tap. The held share returns to the program, so the auditor gains nothing but can hurt a kader. Passing an audit needs the card's tap over an `AuditCheck` naming that auditor, so an auditor alone cannot pass one. An auditor and a kader who holds the card can pass one together. Recommendations: auditors drawn from a pool per audit instead of chosen by the kader, an on-chain reason code for failures, and reporting per auditor.

### F-15 Clinician trust (Medium, trust)

A registered clinician can attest an outcome for any enrolled patient, naming any registered kader with at least `min_visits_for_bonus` paid visits for that patient. The bonus is paid once per patient, up to `max_bonus_payout`. A clinician and a kader together can claim a bonus without a real outcome. Recommendation: require the patient's card tap on the attestation as well, the same way `pass_audit` does, and tie it to a facility record.

### F-16 Audit draw from the ledger PRNG (Low, accepted)

`record_visit` draws with `env.prng()`. The seed is not known before the transaction runs, and the draw is hidden from callers (R-02), so a submitter can neither predict it nor abort on it. The ledger's validators influence the seed. Stellar's documentation describes the PRNG as unsuitable where that influence matters. A validator colluding with a kader to skip audits is outside this program's threat model.

### F-17 A caregiver's tap stands in for the patient's (Medium, design)

For a patient enrolled through a caregiver, every visit and every audit is authorized by the caregiver's card. An audit then shows that the caregiver's card was present, not the patient. A caregiver and a kader together can claim visits that did not happen, the same way a patient and a kader can with the patient's own card (F-01), and the audit does not separate them. Recommendations: enroll through a caregiver only when the patient cannot tap, require more than one caregiver for some patients, and rely more on outcome attestations (F-15) for these patients.

### F-18 The admin can change an enrolled patient's caregivers (Medium, trust)

`patient_account` has an admin who can add and remove caregivers at any time. The console deploys every patient account with the program's admin smart account as its admin, so a change needs the admin key's default rule: the enrollment desk rule only reaches the program. A card enrolled with `enroll` can never be changed, so this is a power the admin does not have over card patients: an admin can add their own card as a caregiver of an existing patient and authorize that patient's visits. Changes publish `caregiver_added` and `caregiver_removed` events. Recommendations: make the account's admin a different party from the program admin, require a registered caregiver's tap to add another, or a delay before a new caregiver can authorize.

### F-19 A card_account authorizes whatever payload its card signs (Low, accepted)

`card_account.__check_auth` does not look at the authorization contexts. It accepts any payload the card signs, so it would authorize anything it is asked to if it held funds or roles. In this design it holds nothing and is used only as a caregiver's delegate, and the patient account restricts the context. Because the RP ID is checked, only pages on the program's RP ID can ask the card for such a signature.

### F-20 Grant deposits are pooled (Informational)

A transfer to a grant's deposit address (the program's address muxed with the grant ID) credits the program's single balance. The grant ID appears only in the token's `transfer` event. The contract does not track a balance per grant, and a visit is not charged to any grant. Per-grant totals are computed off-chain from events (`app/src/grants.ts`), and the RPC keeps events for about seven days, so a long-lived program needs an indexer or archive. Recommendation for a program with restricted grants: record deposits per grant on-chain (a `deposit` function that takes the grant ID) and charge each payout to a grant.

### F-21 The OpenZeppelin Relayer setup (Informational, development tool)

`make relayer` registers the relayer's Stellar secret through the relayer's API as a `plain` signer. The relayer keeps it in Redis, encrypted with `OZ_RELAYER_STORAGE_KEY`, and `relayer/.env` holds both the secret and the API key (mode 0600, gitignored). The relayer's port is published on 127.0.0.1 only. Anyone with the API key can have the relayer fee-bump any signed transaction, up to `max_fee` (1 XLM) each, until its testnet balance is gone. The relayer pays fees only: it holds no role in the program and no TUSD. Recommendations for a hosted setup: a KMS signer instead of a plain key, a policy that limits fee bumps to transactions calling this program, and monitoring of the fee account.

### F-22 A burn must name `grant_receiver` as its destination caller (Low)

`grant_receiver.receive` is open to anyone: Circle's attestation is what authorizes the mint, and the receiver forwards only to its own program's grant addresses, only the amount minted in that call. A burn that names the receiver as mint recipient but leaves `destinationCaller` empty lets anyone submit the message to Circle's MessageTransmitter directly. The USDC is then minted to the receiver without being forwarded, and the receiver has no function that moves it. `make cctp` always sets `destinationCaller` to the receiver, so only the receiver can submit the message. A donor-facing tool that builds burns must do the same. A sweep to a chosen grant, by the program's admin, would make such funds recoverable.

### F-23 What privacy mode trusts (Medium, trust)

- **No audit lottery.** An audit names the patient to the auditor and on-chain, so a batch pays the full tariff at once with no held share, and there is no outcome bonus. A kader and patients who collude face the beacon and the daily limit, but no possession check. A program should keep the fund in `care_batch` small.
- **The card tree.** The admin publishes a root without showing the leaves. An admin who puts a key of their own in the tree, or one card twice with two salts, creates visits that prove correctly. The contract cannot see this. In the public mode an enrollment is at least an on-chain event.
- **The prover's host.** Whoever runs the prover sees the cards' keys, salts and taps, so it learns which patients the kader visited. It cannot change the kader, the day or the visits: the cards signed them.
- **Third-party code.** The verifier is Nethermind's `stellar-risc0-verifier`, which says it has not been audited, and it is called directly, without its router and emergency stop. RISC Zero's proof system had critical soundness bugs fixed as recently as December 2026 (R-05). If another is found, `care_batch` has no way to change its verifier: the admin can revoke every root, which stops all payments.

### R-01 Resolved during development: token error codes aliased contract errors

The first version called `transfer` directly. When the program was underfunded, the Stellar Asset Contract failed with its own error code 10, which clients decoded with this contract's spec as `AlreadyEnrolled`. Transfers now go through `try_transfer`, and any token failure returns `TransferFailed` (code 11), with full rollback.

### R-02 Resolved during development: the audit draw could be retried until it came out "not drawn"

The first version of the lottery stored a status whose "audit" variant encoded 4 bytes longer than "held", and returned the draw from `record_visit`. Soroban fixes a transaction's resources at simulation, while the draw happens at execution. Executions that drew an audit therefore wrote more bytes than simulated and failed. A failure rolls back everything, including the nonce, so a relayer could resubmit the same signed visit until it was not drawn. A wrapper contract could also read the returned draw and abort.

The first `make demo` run on testnet found it: 7 of 7 visits came out "not drawn" at a 50% rate. The fix:

- every visit draws;
- the draw is stored as a `bool` in a record of fixed size;
- `record_visit` returns no draw, and `get_payout` does not show it;
- the draw is published only in the `visit_paid` event, which contracts cannot read.

`the_audit_draw_is_hidden_from_callers_and_costs_the_same_either_way` checks that both outcomes meter identical resources natively. `the_audit_draw_costs_the_same_in_the_built_wasm` checks the same, including CPU instructions, in the deployed Wasm (CI runs it).

### R-03 Resolved during development: a wrong price could pay out the whole program

The tariff is set in rupiah and converted at the oracle's price. Before the cap, an operator posting a tiny USD/IDR rate could make one visit worth the whole unreserved balance. The policy now carries `max_visit_payout` and `max_bonus_payout` in token units, and a payment above them fails with `PriceOutOfBounds` without consuming anything (`a_wrong_price_cannot_push_a_payment_above_the_cap`). `make demo` posts a deliberately wrong rate on testnet, checks the refusal, then restores the rate.

### R-04 Resolved during development: a reused nonce could overwrite an unsettled payout

One intermediate commit moved used nonces to temporary storage (two days) to cut rent, while payout records stayed keyed by nonce. After two days, a new visit signed with an old, public nonce could overwrite a payout that nobody had settled, leaving its held share reserved forever. That version was deployed to testnet once and replaced the same day. The payout record itself now marks the nonce used (see "Replay protection").

### R-05 Resolved during development: the published Stellar verifier accepts forged proofs

RISC Zero's advisories GHSA-g6qg-9j8p-7j87 (November 2026) and GHSA-2hwm-f3w3-mqh4 (December 2026) describe flaws in the circuits of every release before 3.2.0. Each lets a prover produce a proof of a false statement, with any image ID and journal. The verifier contract's logic is not at fault, but a verifier built with an older release's parameters accepts such proofs. Nethermind's Stellar verifier, at its latest commit, embeds the parameters of 3.0.0. Deployed as published, it would have let anyone submit forged batches of up to 16 made-up visits each, as many as they liked, until `care_batch` was empty. The money can only go to a registered kader, so the likely thief is a kader.

`make zk` replaces that one file with the 3.2.0 parameters (`zk/verifier/parameters.json`: control root, BN254 control ID and verifying key, taken from the `risc0-circuit-recursion` 4.2.0 and `risc0-groth16` 3.0.7 crates). The verifier's selector is a hash of all of them. The script reads it from the deployed contract and requires `0x2f34b762`, the value RISC Zero published for 3.2.0. The prover is pinned to 3.2.0 and refuses to write a proof with another selector.

## Off-chain notes

- `make offramp` signs the test anchor's SEP-10 challenge with the kader's key only after `WebAuth.readChallengeTx` has checked it: signed by the anchor's `SIGNING_KEY` from its stellar.toml, for this account, home domain and web auth domain, with sequence number 0 and only manage-data operations. A signed challenge therefore cannot be submitted as a payment. The JWT is kept in memory and not written to disk. The anchor's form gets fictional details (`kader@example.com`).
- `.env` and `.env.hosted` are written with mode 0600 and are gitignored. `deployments/testnet.json` and `deployments/hosted.json` hold public values only. The scripts never print secrets.
- Error names are decoded from the deployed contract's own spec (`spec.errorCases()`), not from a hand-maintained table, so they cannot drift from the Rust enum.
- `derToCompactLowS` range-checks r and s (0 < x < n) and always outputs low-S.
- The server reads the audit draw from the transaction's `visit_paid` event, not from a return value.
- The console waits 10 s past a payout's window before offering Settle, because ledger time trails the wall clock by up to one ledger.
