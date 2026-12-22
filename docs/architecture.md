# How a visit becomes a payment

[Documentation](README.md) · [Testnet evidence](evidence.md) · [Security self-review](security-notes.md) · [Contract errors](reference.md#contract-errors)

The enrollment desk decides which credential represents a patient. That credential then signs a specific visit, including the worker who will receive payment. The [console server](../app/src/server.ts) prepares and relays the request. [`care_program`](../contracts/care_program/src/lib.rs) verifies it and controls the funds.

## Direct visit

```mermaid
sequenceDiagram
    participant K as Patient key
    participant S as Console
    participant P as care_program
    S->>P: Visit and beacon
    P-->>S: Challenge
    S->>K: Sign challenge
    K-->>S: Assertion
    S->>P: record_visit
    Note over P: Verify and price
    Note over P: Pay 70%, hold 30%
    P-->>S: Receipt and audit draw
```

The console spans the worker's browser and the server. The browser talks to the credential via WebAuthn. The server simulates `challenge` and relays the signed visit. The program reads the oracle and pays through the Stellar Asset Contract in the same transaction.

**Enrollment.** [Setup](../app/scripts/setup.ts) creates a test dollar asset (TUSD), its Stellar Asset Contract, a price feed, an admin smart account and a funded program. It registers two workers, an auditor and a clinician. The desk calls `enroll` to bind a random 32-byte patient handle to a credential ID, P-256 public key and initial counter of zero.

**Challenge.** Once per UTC day the [operator](../app/src/operator.ts) posts a random 32-byte beacon. The server prepares `Visit { patient, kader, service, nonce, beacon }` with a 16-byte random nonce. It gets the challenge from the contract by simulation. The contract hashes its own address and the tagged visit statement, including the ledger day, in Stellar's XDR encoding. The day prevents reuse tomorrow. An unpredictable beacon keeps someone holding a card today from collecting tomorrow's signature.

**Signature.** The [browser](../web/src/card.ts) requests ES256 with a roaming authenticator. The server checks the configured origin and [converts the signature](../app/src/webauthn.ts) from DER to compact low-S form. The contract uses Soroban's native `secp256r1_verify`. Any account can relay a valid direct visit and pay its fee. Substituting a different worker changes the challenge.

**Checks in order.** The [contract tests](../contracts/care_program/src/test.rs) exercise the failure order, including visits with multiple faults.

1. The worker must be registered and the handle enrolled with a card.
2. The nonce must be unused, the beacon current and the patient unpaid that UTC day across all workers.
3. The [shared WebAuthn verifier](../contracts/webauthn/src/lib.rs) checks the relying party (RP) ID hash, user presence flag, client data type and challenge, counter and P-256 signature. Nonzero counters must increase. Zero is accepted for authenticators without counters.
4. The current price must satisfy the policy and the unreserved balance must cover the full visit.

**Payment.** The transaction records the payout, updates the daily limit and visit count, reserves the held share and transfers the upfront amount. A failed transfer rolls back the writes. The persistent payout record doubles as the replay marker, even after archival. The first successful submission wins. A repeat fails with `NonceUsed`.

## Pricing and settlement

The [testnet policy](../app/src/program.ts) sets a **Rp 50,000** tariff. The [operator's SEP-40 feed](../contracts/fx_oracle/src/lib.rs) publishes the USD price of one rupiah to 14 decimals, using the [ECB reference rate via Frankfurter](../app/src/fx.ts) or an explicitly supplied rate. The console attempts refresh at 20 hours when preparing a visit. The [conversion](../contracts/care_program/src/oracle.rs) rounds down to token base units. The program rejects missing, future, nonpositive or over-seven-day-old prices and caps a visit at 5 TUSD and a bonus at 10 TUSD.

The operator can still post a misleading fresh rate. A [separate EUR quote](evidence.md#programs-and-roles) demonstrates the same interface with Reflector. The IDR feed remains operator-controlled.

Every visit pays 70% immediately. The program protects the remaining 30% from subsequent payments. A ledger PRNG draw selects a visit with 50% probability. Calling contracts cannot read the result from the return value or payout getter. The console reads the `visit_paid` event. Equal resource costs for both outcomes matter because a caller could otherwise retry a failed transaction to avoid an audit. See [the original failure and regression tests](security-notes.md#r-02-audit-selection).

| Open payout | Who acts and when | Where the 30% goes |
| --- | --- | --- |
| Selected, second tap | Registered auditor calls `pass_audit` by the 120-second deadline | Worker |
| Selected, failed check | Registered auditor calls `fail_audit` while open | Back into the pool |
| Selected, deadline missed | Anyone calls `settle` after the deadline | Back into the pool |
| Unselected | Anyone calls `settle` after the deadline | Worker |

The audit challenge covers a different statement containing the visit nonce and auditor. A visit tap cannot pass an audit. Expiry alone moves no funds. The testnet window and selection rate let a reviewer see both paths within minutes.

**Clinical outcome.** A registered clinician can attest `1` (cured) or `2` (treatment completed). The policy pays a one-time Rp 100,000 equivalent after at least one paid visit by the named worker. The patient can be enrolled with a card or through a caregiver. The clinician's judgment is trusted.

**End of the program.** The policy names a donor and an end date. From that date the donor can call `withdraw_unspent` to receive the balance that is not held for a visit. Before it, the call fails with `ProgramNotEnded`.

## Who can authorize a call

| Authority | Implementation and scope |
| --- | --- |
| Program holder | The [OpenZeppelin smart account](../app/src/smartaccount.ts) uses Smart Account Kit's build and Ed25519 verifier. Its default rule has one signer. The holder registers and removes staff, revokes lost cards, manages rules and can change caregivers. |
| Donor | An address fixed at deployment. It can withdraw unspent funds after the end date and has no other role. |
| Enrollment desk | A second Ed25519 signer uses a rule scoped to this program. [`function_allowlist`](../contracts/function_allowlist/src/lib.rs) requires all signers of the rule and permits only `enroll` and `enroll_account`. Setup sets expiry in ledgers, nominally 30 days locally. |
| Caregiver | The [patient account](../contracts/patient_account/src/lib.rs) accepts only `record_visit_for` and `pass_audit_for` on this program. It delegates to registered [card accounts](../contracts/card_account/src/lib.rs) using CAP-71 (Protocol 27). Each verifies a WebAuthn assertion over the authorization payload. |
| Relayer | Signs and submits transactions. It has no payment role in the contract. An optional [OpenZeppelin Relayer](../app/src/ozrelayer.ts) pays fees by wrapping signed transactions in a fee bump. |

For a caregiver, the desk calls `enroll_account` instead of `enroll`. The [delegation client](../app/src/delegation.ts) simulates the call, attaches the delegate, obtains a signature and simulates again. The program checks the nonce, beacon and daily limit before asking the patient account for authorization. A delegated audit also requires the auditor. The split and settlement rules are unchanged.

## Funding and withdrawal

- **Grant deposits.** [Muxed contract addresses](../app/src/grants.ts) combine the program address with a grant ID (Protocol 30, `W...`). The token's `transfer` event carries `to_muxed_id`. The console totals the available events off-chain. The contract pools deposits, so it cannot assign a payout or a refund to one grant.
- **Arc to Stellar.** The [CCTP client](../app/src/cctp.ts) names [`grant_receiver`](../contracts/grant_receiver/src/lib.rs) as both mint recipient and destination caller and encodes the grant address in hook data. A project test against Circle's then-deployed forwarder found it rejected `W...` recipients. The custom receiver verifies the recipient belongs to its program, calls Circle's MessageTransmitter and forwards only the amount minted in that call.
- **Stellar to an anchor.** The [anchor client](../app/src/anchor.ts) discovers endpoints with SEP-1, checks and signs the SEP-10 challenge, starts a SEP-24 withdrawal and sends test USDC with the requested memo. The [script](../app/scripts/offramp.ts) supplies fictional form data. The test anchor simulates a USD payout. A licensed rupiah payout is still a proposal.

The last two workflows run separately from the TUSD console. Both use distinct test USDC programs administered by the setup key.

## Private batches

[`care_batch`](../contracts/care_batch/src/lib.rs) is a separately funded, script-only experiment. It reads worker registration, the beacon and the capped tariff from `care_program`. It pays one worker for up to 16 visits in a single transaction.

1. The program maintains an off-chain Merkle tree of public keys and secret per-card salts. The admin publishes a root.
2. Each credential signs a challenge covering the batch contract, worker, UTC day, beacon and nonce. The [RISC Zero guest](../zk/methods/guest/src/main.rs) runs the [batch statement](../zk/core/src/lib.rs), checking assertions, tree membership and duplicate nullifiers.
3. The [host](../zk/host/src/main.rs) proves the computation. The batch contract rejects spent nullifiers and reconstructs the public journal. A verifier contract uses Soroban's BN254 host functions to check the Groth16 proof against the journal digest and guest image ID. If verification succeeds, the worker receives the full tariff per visit.

A nullifier is a daily identifier derived from the salt, contract and day. The ledger shows the worker, day, count, root and nullifiers. Card keys, signatures, handles and service codes stay off-chain. The prover sees the inputs. Separate enrollment in both modes can yield two payments. There is no audit lottery or outcome bonus in batch mode.

The [TypeScript implementation](../app/src/zk.ts), guest and contract share test vectors. See [proof measurements](evidence.md#private-batch), [verifier parameters](../zk/verifier/parameters.json) and [trust assumptions](security-notes.md#f-23-private-batches).

## Data boundaries

Public transactions can link patient handles, credential IDs, workers, service codes, times and outcomes. Random handles provide pseudonyms. Membership in a TB program can itself be sensitive. Caregiver accounts add public links.

The server stores fictional labels and visit records under `app/data/`. Only records for the active program load. Pending challenges and replay data live in memory. The console exposes the latest 20 payouts, the latest 50 patients for outcomes and available grant events. It has no login, offline submission queue or complete history API.

The [browser test card](../web/src/testcard.ts) stores a private key in local storage when available. A click sets its user presence flag. The desk requests no hardware attestation. The contract can establish that the enrolled key signed, but cannot identify its holder, distinguish a software card from hardware, or verify treatment.
