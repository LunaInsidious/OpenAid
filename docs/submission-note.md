# OpenAid — Assumptions, Trust Model and Threat Model

Written note for the XRPL Hackathon at Blockchain Kaigi 2026 (Track 2, Riverine flood).
Setup and demo steps are in the [README](../README.md); design decisions are in [decisions.md](decisions.md).

## The XRPL primitive, in one sentence

OpenAid locks each donor's RLUSD in a separate XRPL Token Escrow per beneficiary, so the ledger itself fixes who gave, who can receive, how much, and until when, and returns unclaimed money to that same donor when `CancelAfter` passes, without anyone having to trust the platform's own records of where the money went.

## Speed: no manual step between a programme opening and payment

Donors pledge in advance: an amount per programme and their policy. When the coordinator opens a programme, every pledged donor joins at once, with the same ledger-balance check as joining by hand. From then on nothing waits for a person: a resident applies, the policies decide, each donor's signing agent signs its escrow, and the resident claims.

A watcher reads JMA's disaster-information XML feed. When a designated-river flood forecast for one of the city's rivers reaches warning level 3, the coordinator is alerted and can register the disaster from the alert with the zones and rivers filled in; for a disaster in progress, new forecasts update the zone assessments without anyone acting.

## Track 2: a fast small grant and a slow large tranche on one rail

The city and the prefecture pay small grants on the zone's damage score, so a resident is paid the day they apply. The national tranche is larger and waits for the municipality's survey of the house: the damage certificate (罹災証明). The Mock Government puts the certificate's level (total, large-half, medium-half, half, quasi-half) on the resident's aid wallet as an XRPL credential. The national policy pays by that level. Where damage is evident across a zone, one decision by the municipality certifies every household in it (zone judgement, 一括判定), so surveys are needed only for the households in doubt; an individual survey result is never overridden. OpenAid reads the level from the ledger when the resident applies, and the worker checks it again before the national `EscrowCreate`. Both tranches use the same application, escrows, deadlines and reversion.

## What runs where

| Layer (official) | On the XRP Ledger | Off-chain (OpenAid) |
|---|---|---|
| Verified eligibility | The Mock Government's own XRPL account issues a `CredentialCreate` (type `OpenAid/VerifiedResident`, no personal data) to each resident's aid wallet, on proof of its identity credential and the wallet's key, and deletes it on revocation. It also issues the household's damage certificate as a credential (`OpenAid/HouseDamage/<level>`). OpenAid reads it from the validated ledger when a resident applies and before every `EscrowCreate`, and refuses without it. | Mock Government issues a signed credential (zone, age band, household). A damage oracle scores each zone. A policy engine decides eligibility and amount. |
| Programmable disbursement | `EscrowCreate` per (donor, beneficiary) with a fixed `Destination`, amount and a PREIMAGE-SHA-256 `Condition`. `EscrowFinish` pays exactly that wallet. | Base grant, severity tiers, elderly and repeat-hit top-ups, household cap. |
| Layered donor flows | Every escrow is owned by the donor's own account, so each donor's money is traceable to each beneficiary on the ledger. Individual gifts are `Payment`s to a donor's account. | Donor policies, versions, priorities. Gift-to-contribution mapping (memo). |
| Expiry and reversion | `CancelAfter` on every escrow. After it, `EscrowFinish` fails and `EscrowCancel` returns the tokens to the donor. | A worker submits `EscrowCancel` when the validated ledger's close time passes the deadline. |

Token: the hackathon's Testnet RLUSD (issuer `rpcFL7MzZvGYFCihoUx9nrhhgAp4nSDdvG`, `AllowTrustLineLocking` on). The local demo uses a Mock RLUSD issued by a local test issuer.

## Who is trusted for what

| Party | Trusted for | Not trusted for (the ledger enforces it) |
|---|---|---|
| Mock Government (identity provider) | The truth of the attributes it signs: residence zone, age band, household; issuing and deleting the on-ledger eligibility credential; the damage certificate's level. | — |
| Damage oracle | The zone damage score. Inputs, features, weights and contributions are stored for every assessment and shown to coordinators. | — |
| Platform operator (API and worker) | Running the policy engine honestly; holding escrow preimages and releasing them on claim; submitting cancels on time. It holds no donor key: it can only ask a donor to sign. | Changing an escrow's destination, amount or deadline after creation; paying a claim after `CancelAfter`; paying the same escrow twice; hiding a created escrow or its result from anyone reading the ledger. |
| Donors | Funding their account; choosing their own conditions; signing their own escrows (agent or browser). | — |
| XRPL validators | Ordering and validating transactions. | — |

What the ledger does **not** guarantee, and we do not claim:
- that eligibility decisions are correct (they are off-chain);
- that the household cap holds (it is enforced by a database lock, not by the ledger);
- that damage scores are accurate;
- how beneficiaries spend the money after receiving it;
- full anonymity: addresses and amounts are public;
- that the operator cannot withhold a payout: it holds the preimages, so it can refuse to finish an escrow. If it does, the escrow expires and the money goes back to the donor, never to the operator.

## Assumptions

- Identity data is synthetic. Mock Government stands in for a national digital ID; its signing key is trusted directly (no trust registry or DID resolution yet).
- Damage data: the river signal is real (JMA designated-river flood forecasts for the 6 December 2026 northern Kyushu event, archived verbatim with SHA-256 provenance). Rainfall, SAR, inundation model and field reports are synthetic or typed in by coordinators. Zones are fictional and mapped onto real forecast areas.
- Fusion method: each source is normalised to 0..1 and combined by a fixed-weight logistic model (`fusion-logistic-v0`: intercept −4; weights inundation 2.5, JMA flood level 2.0, SAR 2.0, river gauge 1.5, field reports 1.5, rainfall 1.0). Missing sources are rescaled rather than counted as zero, and lower the confidence. Fewer than two sources are refused. Weights are hand-set, not trained.
- Donors sign their own `EscrowCreate` and `TrustSet`. The worker leaves each one unsigned as a signing request. The donor's agent (or browser) signs it if the donor's own rules allow it: same token, an expiry and a condition present, under a per-escrow limit. The API accepts the blob only if the account's own key signed it and it matches the request exactly. The demo donors' agents use test keys made by the bootstrap; the API and worker discard those keys on load.
- Beneficiary wallets are created in the beneficiary's browser; the key never leaves it. The operator funds the reserve.
- Demo amounts are scaled to fit the Testnet RLUSD faucet (100 RLUSD per wallet per day).

## Threat model

| Threat | Mitigation | Status |
|---|---|---|
| False identity | Credential signed by Mock Government (Ed25519 JWT): issuer, audience, expiry and signature verified; revocation checked at session start. Revocation also deletes the on-ledger eligibility credential, which blocks new allocations and escrows | Implemented, E2E-tested (tampered and revoked credentials rejected; revoked resident's application refused) |
| Operator faking eligibility | The eligibility credential and the damage certificate come from the government's account; the eligibility credential is issued only on the resident's identity credential and a signature by the wallet's key. The worker checks both on the ledger before each escrow | Implemented, E2E-tested (a request signed by another key refused) |
| Claiming with someone else's wallet | Challenge signed by the wallet's key before it is bound | Implemented, E2E-tested |
| Same household applying twice, or concurrently | Stable per-relying-party household pseudonym; row lock on the household's cap; one live allocation per donor and household (unique index) | Implemented, E2E-tested (concurrent applications total exactly the cap) |
| Donor budget overrun | Budget row lock; budget may not exceed the donor's ledger balance; gifts add only what the ledger shows delivered | Implemented |
| Double payment | One escrow per allocation; the ledger rejects a second `EscrowFinish` (`tecNO_TARGET`); jobs are idempotent and settled by hash | Implemented, tested on rippled |
| Claim after the deadline | `CancelAfter`: the ledger rejects `EscrowFinish` (`tecNO_PERMISSION`) | Implemented, tested on rippled |
| Wrong fulfillment | Ledger rejects it (`tecCRYPTOCONDITION_ERROR`) | Tested on rippled |
| Operator falsifies the money trail | Donor and auditor screens read balances and escrows from the validated ledger; the auditor reconciles every allocation against escrow objects and transaction results | Implemented |
| Fake gift registration | A gift is counted only from a validated, successful `Payment` to the contribution's donor account, by delivered amount (not `Amount`), once per tx hash | Implemented, E2E-tested |
| Personal data on the public ledger | Memos carry only opaque ids (allocation id, contribution id) and the decision digest; no names, addresses, birth dates or household data on-chain. The digest covers the random allocation id, so it cannot be matched against guessed household data | Implemented, checked on raw transactions |
| Linking a beneficiary across services | Dedicated aid wallet per beneficiary; pairwise pseudonyms from the identity provider | Implemented. Amount patterns on a public ledger can still help re-identify people. |
| Manipulated damage scores or decisions | Every assessment stores its inputs, features and weights; real JMA messages are stored verbatim with hashes. Each `EscrowCreate` carries a SHA-256 digest of the allocation's decision record (assessment inputs and contributions, donor policy version, checks, amount breakdown, destination, condition), signed by the donor together with the escrow. The auditor recomputes it from the database | Implemented, E2E-tested (a decision edited in the DB after locking is reported as inconsistent) |
| Operator key compromise | Keys are outside Git; network guard refuses Mainnet (network name, URL and server `network_id` must match) | Prototype: operator and issuer keys are in a local state file; donor keys never reach the platform (D-03) |
| Lost XRPL connection or unknown result | Signed blob, hash and `LastLedgerSequence` stored before submission; re-signed only once the window is fully validated and the tx is absent | Implemented. A watchdog reconnects when xrpl.js's own reconnect attempt fails (seen on Testnet: the worker otherwise stayed disconnected); a fault-injection test cuts the connection, keeps the node unreachable and checks the gateway recovers |
| Missed ledger events | Mismatches are detected and shown (donor and auditor screens) | No indexer: not repaired automatically |
| Platform moving donor funds | The platform has no donor key. A signed blob is accepted only if it is signed by the request's account and identical to the request. The donor's signer refuses anything but its token's escrows with an expiry, under its limit. | Implemented, E2E-tested (another key's blob and a tampered blob refused); unit-tested rules |
| Spoofed staff or donor login | — | Demo only: organisation login is a header. API binds to 127.0.0.1. |

## What would need to be true for a real deployment

1. **A real identity provider** (national digital ID via OIDC or verifiable credentials with selective disclosure), a trust registry for issuers, and continuous revocation checks.
2. **A trained and validated damage model** on real satellite (flood extent, SAR), rainfall and gauge data, with error bounds published per zone.
3. **An indexer** that follows every relevant account and backfills after downtime, so the database is repaired from the ledger, not only checked against it.
4. **Real organisation authentication**, donor onboarding checks (KYC/AML), and key management (KMS/HSM) for the operator.
5. **Key recovery and reserve recovery** for beneficiary wallets (wallet apps, `AccountDelete` after the programme).
6. **Use restrictions, if required by a donor**, need a different design: paying vetted merchants or contractors directly instead of the beneficiary. A plain RLUSD payment cannot restrict how it is spent.
7. **Small gifts at scale** stay pooled under an organisation. Making every individual a donor would multiply escrows, owner reserves and keys by the number of givers.
