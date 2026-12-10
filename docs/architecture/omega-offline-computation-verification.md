# STE-122: Offline computation verification

Base main: `3ee939d02b5f588d06d07ea4590699f286a50da8` (merged #124).
Donor #122 and #123 remain untouched. This change does not alter settlement,
database roles, leases, transport, admission, or the historical evidence archive.

## Why

Ed25519 authenticates signed receipt metadata. A trusted signer can still
sign a semantically incorrect result or an incorrect unit count. The new
read-only verifier additionally binds the original expected task, principal,
correlation and causation IDs, idempotency, capability version, input and
request digests, declared resource ceiling, settlement units and deadline.
It then recomputes the bounded pure capability and compares its result digest.

The verifier does not receive a writable store, credentials or network
transport. It never changes the execution ledger, settles another task or
publishes an event. The reviewer supplies the expected original task,
trusted public key, issuer, audience, account and source pin independently
of the received bundle. Proxy/getter/cycle and bounded data guards apply.

## Offline CLI

```sh
node scripts/omega-verify-computation.mjs ATTESTATION.json PINNED_TRUST.json EXPECTED_TASK.json
```

The trust file has exactly issuer, keyId, audience, accountId, publicKey
(Ed25519 SPKI PEM), and sourceCommit. Expected task is the original Phase II
wire envelope, not an inferred copy from the receipt. Store both trusted
files under reviewer-controlled permissions. Exit 0 indicates
VERIFIED_LOCAL_RECOMPUTATION; 1 indicates verification denial; 2 indicates
invalid CLI/config/file input. The program does not echo the task or result.

## Assurance boundary

This is a separate verification execution using the SAME versioned pure
implementation, not a separately implemented mathematical oracle. A source
pin checks the receipt's claimed revision against reviewer configuration;
operators must independently verify the executing verifier's provenance.
It does not prove historical admission, trusted signing time, external
CERBERUS/TÖEPÄRA, PANDORA accounting authority, journal inclusion, or release
authorization. Legacy attestation and Phase II runtime are unchanged.

Regression cases include a syntactically valid, correctly signed but false
result, incorrect resource units, wrong principal, and late settlement;
these may pass signature-only verification but must fail recomputation.
The fenced PostgreSQL twelve-route test checks attested reproducibility
after takeover and confirms no journal mutation by the review path.

External authorities, least-privilege roles, outbox/inbox and full-stack
benchmarks remain separate integration gates; no live money, providers,
deployment, migration to production or automatic merge.
