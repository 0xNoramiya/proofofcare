# Security notes: care_program self-review

Scope: `contracts/care_program/src/lib.rs` and `b64.rs` at the commit that adds this file, plus the off-chain pieces that hold keys (`app/src/server.ts`, `app/scripts/setup.ts`). This is a self-review by the author, written the way an external audit report would be. It is not an independent audit.

Method: line-by-line reading against the specification, a threat model per caller, and the 30 unit tests in `contracts/care_program/src/test.rs`. Each claim marked "tested" has a named test.

## Summary

| ID | Finding | Severity | Status |
|----|---------|----------|--------|
| F-01 | A tap proves the card was present, not that care happened | High (design) | Acknowledged. Mitigations designed, not built |
| F-02 | Lost or stolen cards and departed kaders cannot be revoked | Medium | Open, roadmap |
| F-03 | Program funds cannot be withdrawn or reassigned | Medium | Open, roadmap |
| F-04 | Patient handle and kader are publicly linkable on-chain | Medium (privacy) | Acknowledged |
| F-05 | One NFC hold may yield more than one assertion | Low | Open, roadmap |
| F-06 | Global nonce namespace lets a card holder block an unpaid visit | Low | Open |
| F-07 | Counter ordering lets a holder of two assertions void the older one | Low | Accepted |
| F-08 | `origin` and `crossOrigin` are not checked on-chain | Low | Accepted, checked off-chain |
| F-09 | Enrollment accepts any 65-byte key starting with 0x04 and synced passkeys | Low | Open |
| F-10 | Single admin key, no rotation, no upgrade path | Informational | Accepted for the MVP |
| F-11 | Console server is unauthenticated and holds the admin key | Informational (dev tool) | Bound to 127.0.0.1 |
| F-12 | Used-nonce entries accumulate and carry rent | Informational | Accepted |
| R-01 | Token error codes aliased contract error codes | Fixed during development | `TransferFailed` (code 11) |

## What was checked and holds

**Check ordering.** `record_visit` runs nine steps in the order the specification lists, each failing with its own code: kader registered (1), patient enrolled (2), nonce unused (3), RP ID (4), user present (5), client data (6), counter (7), signature (8), effects and transfer (9). `checks_run_in_the_documented_order` builds payloads with several faults at once and asserts that the earliest check wins at every step. All checks before step 9 are pure reads, so the order affects only which error a bad payload gets, never state.

**Rollback.** Every failure path either returns `Err` or panics (step 8). Both roll back every write in the invocation, including the nonce write and counter update in step 9. `low_contract_balance_fails_without_consuming_the_nonce` shows that an underfunded transfer leaves the nonce unused and the counter unchanged, and that the same signed payload pays once the program is topped up.

**Authorization.** `register_kader` and `enroll` load the admin from instance storage and call `require_auth` on it. They never trust a caller-supplied address (tested: `non_admin_cannot_register_a_kader`, `non_admin_cannot_enroll_a_card`, `admin_calls_require_the_admin_signature`). `record_visit` has no `require_auth` by design. The happy-path test asserts `env.auths()` is empty after a payment. The contract's own transfer is authorized implicitly as the direct caller of the token.

**What an arbitrary caller of `record_visit` can do.** Anyone can submit. Without a valid signature from an enrolled card over the exact `Visit`, every path fails. With a valid signed payload, a third party can only cause the outcome the card signed: the payee is `visit.kader`, which is inside the signed challenge (`swapping_in_another_registered_kader_fails_with_bad_client_data`), and the amount is the contract's fixed tariff. Front-running a relayer pays the same kader and makes the relayer's copy fail with `NonceUsed`, which costs the relayer a fee and nothing else. Changing `service` or `nonce` after signing fails (tested).

**Challenge binding.** The challenge is `sha256(contract address XDR || Visit XDR)`. A contract address is derived from the network ID, deployer and salt, so a signature for one program cannot be spent at another program, or on another network (`a_signature_for_one_program_cannot_be_spent_at_another`, `challenge_is_deterministic_and_bound_to_the_contract_address`). Clients obtain the challenge by simulating `challenge(visit)` and never re-encode the struct, so encoder disagreements between JS and Rust are impossible.

**clientDataJSON parsing.** The contract does not parse JSON. It compares the first 80 bytes against `{"type":"webauthn.get","challenge":"` + 43-char base64url challenge + `"`, then ignores the rest. This accepts what browsers emit (key order is fixed by the WebAuthn serialization rules) and fails closed on anything else: other key orders, whitespace, padding, standard base64, a longer challenge string, `webauthn.create` (tested: `client_data_must_carry_exactly_this_challenge`, `webauthn_create_type_fails_with_bad_client_data`). Trailing keys such as Chrome's `other_keys_can_be_added_here` are accepted (`chrome_style_trailing_key_in_client_data_is_accepted`).

**Signature.** The host's `secp256r1_verify` checks the signature over `sha256(authData || sha256(clientDataJSON))` and rejects high-S values, so signatures are not malleable (`a_high_s_signature_is_rejected_so_clients_must_normalize`). Replay protection does not rely on non-malleability anyway: it is keyed on the nonce. Wrong-key and tampered signatures fail (tested).

**Storage keys.** One `#[contracttype]` enum, `DataKey`, holds every key: `Config`, `Kader(Address)`, `Patient(BytesN<32>)`, `Used(BytesN<16>)`. Variant names are distinct, so no two logical entries can share a ledger key. The token's state lives in the token contract.

**TTLs.** The instance is extended (threshold 7 days, to 30 days) on every write and on every `record_visit`. Persistent entries are extended (threshold 30 days, to 120 days) when written, and the kader and patient entries again when read by `record_visit` (`record_visit_extends_ttls`). The host clamps extensions to the network maximum. Replay protection does not depend on TTL: `Used` entries are persistent, so an expired entry is archived, not deleted, and a transaction that touches it must restore it, after which `has` is still true. Temporary storage would have been unsafe here.

**Arithmetic.** The only arithmetic is comparisons on `u32` counters and the fixed `i128` tariff, which the constructor requires to be positive. The release profile keeps `overflow-checks = true`.

**Reentrancy.** The only external call is the token transfer, made last, after all effects. The Soroban host forbids re-entering a contract.

## Findings

### F-01 A tap proves the card was present, not that care happened (High, design)

The contract verifies that the enrolled card signed this visit and that a user-presence flag was set. It cannot know who held the card or whether a visit took place. A kader who keeps a patient's card, or a patient who sells taps, defeats the scheme. This is the central residual risk of "No tap, no pay", and the reason the README lists a daily beacon, an audit lottery with card-possession checks and an audit window on split payouts as designed mitigations. None of them are built.

### F-02 No revocation of cards or kaders (Medium)

There is no function to deregister a kader or revoke a card. A lost card keeps signing valid visits for any registered kader, and a kader who leaves the program stays payable. Re-enrolling a replacement card needs a new handle (`AlreadyEnrolled` blocks rebinding). Recommendation: admin-gated `revoke_patient(handle)` and `remove_kader(kader)` with events, checked in steps 1 and 2.

### F-03 Program funds cannot be withdrawn (Medium)

No function moves tokens out except `record_visit`. Unspent donor funds are locked if the program ends, the token is migrated, or the admin key is lost. This removes an admin rug-pull vector but is not acceptable for real escrow. Recommendation: a donor-controlled (not admin-controlled) `sweep` after a program end date, or a timelocked return to the funding address.

### F-04 Public linkage of patient handle and kader (Medium, privacy)

`visit_paid` events put `kader` and `patient` (the handle) in topics, and the transaction arguments carry the same data. No name or ID number is on-chain, but anyone can count visits per handle and see which kader serves which handle and when. In a small village, the pattern of a daily visit from a known TB kader can itself be revealing, and TB carries stigma. The handle is random, so the link to a person exists only in the puskesmas's local table (`app/data/patients.json`), which must be protected as health data. Recommendations: rotate handles per treatment episode, keep the handle out of event topics, and the ZK privacy mode listed under "Designed, not built".

### F-05 One NFC hold may yield more than one assertion (Low)

Over NFC, user presence means "the card is in the field". A malicious kader app could request several assertions, with different nonces, during one hold and submit them as several visits. Each is individually valid. Recommendation: an on-chain rate limit, at most one paid visit per patient handle per service per day, stored per handle.

### F-06 Global nonce namespace allows blocking an unpaid visit (Low)

`Used` is keyed by nonce alone. If a visit's transaction fails after reaching the network, for example with `TransferFailed` while the program is underfunded, its nonce becomes public while still unused. Someone with a tap from any enrolled card can then pay a different visit with that same nonce, and the original visit can never pay (`NonceUsed`). It needs a real card tap and only blocks, never redirects, funds. Recommendation: key replay protection by `(patient, nonce)` or by the challenge hash itself.

### F-07 Counter ordering (Low, accepted)

If someone holds two signed assertions from the same card, with counters 5 and 6, submitting 6 first makes 5 fail with `CounterNotIncreasing`. The kader then needs a new tap for that visit. This is inherent to clone detection with counters. A counter of 0 is always accepted, as specified, which also means cards that do not implement counters get no clone detection.

### F-08 Origin not checked on-chain (Low, accepted)

The contract binds assertions to the RP ID through `rpIdHash`. The browser enforces that the page origin is allowed to use that RP ID. The contract does not check `origin` or `crossOrigin` in `clientDataJSON`. A page on another allowed origin for the same RP ID, or a permitted cross-origin iframe, could request a signature, but it would still need a physical tap of the enrolled card. The relayer server rejects assertions whose `origin` differs from its configured `ORIGIN` (`OriginMismatch`) before sending anything.

### F-09 Enrollment input validation (Low)

`enroll` checks only that the key starts with `0x04`. An off-curve key makes every visit for that handle fail in step 8, which is a self-inflicted denial of service by the admin, not a bypass. The off-chain enroll path derives the key from a browser SPKI and checks the P-256 header. Separately, nothing rejects synced (backup-eligible) passkeys, so a patient's phone passkey could be enrolled instead of a device-bound card, and synced credentials can be copied to other devices. Recommendation: reject authenticatorData with the BE flag (0x08) set if only device-bound cards are wanted.

### F-10 Single admin key, no rotation, no upgrade (Informational)

The admin is fixed at deploy time. Losing the key stops enrollment forever, and leaking it lets an attacker register their own kader and enroll their own card, then drain the program one tariff per transaction. The contract has no upgrade function, so donors know the rules cannot change under them. A production version would put the admin behind a multisig or a smart account with context rules.

### F-11 Console server (Informational, development tool)

The Hono server has no authentication. It signs `enroll` with the admin key and pays fees with the relayer key, and both secrets sit in plaintext in `.env`. It binds to `127.0.0.1` by default. `adb reverse` and local tunnels still work, but other machines on the LAN cannot reach it. Setting `HOST=0.0.0.0` would let anyone on the network enroll cards and spend relayer fees. A deployment needs operator login for enrollment and a separately hosted relayer.

### F-12 Storage growth (Informational)

Every paid visit writes one persistent `Used` entry with 120 days of TTL. The relayer pays that rent inside the visit's fee. Entries are never deleted. A visit deadline inside `Visit`, with temporary nonce storage outliving the deadline, would bound both rent and state.

### R-01 Resolved during development: token error codes aliased contract errors

The first version called `transfer` directly. When the program was underfunded, the Stellar Asset Contract failed with its own `BalanceError`, which is contract error code 10. That code propagated out of `record_visit`, and clients decoded it with this contract's spec as `AlreadyEnrolled`. The transfer now goes through `try_transfer`, and any token failure returns `TransferFailed` (code 11), with full rollback. The underfunding test asserts the exact code.

## Off-chain notes

- `.env` is written with mode 0600 and is gitignored. `deployments/testnet.json` holds public values only. The scripts never print secrets.
- Error names are decoded from the deployed contract's own spec (`spec.errorCases()`), not from a hand-maintained table, so they cannot drift from the Rust enum.
- `derToCompactLowS` range-checks r and s (0 < x < n) and always outputs low-S. It reads DER integers as unsigned magnitudes, without enforcing minimal encoding, because the on-chain verification is what matters and some authenticators emit sloppy DER.
