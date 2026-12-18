# STE-119 and STE-122. Scoped native sandbox

Start from KRATT #172 and the two exact proof files from #166. The NEXUS
contracts and registry come from f28b0f8e101d3e86a5da00554b4de1d6012e66a4.
The sandbox view retains unresolved canonical ownership for every component.
The host supplies repository IDs, refs, checkout bytes, key enrollment and
approvals. A change to a repository path, ID, fork flag, artifact or tenant
requires fresh approval. Matching names or commits confer no authority.

## Run

Use Node 22, locked npm dependencies and an isolated PostgreSQL instance
with the database named kratt_inference_test on 127.0.0.1. The test creates
random private schemas and test logins. Use an ephemeral owner for setup.
The GOLIATH pipeline sets W03_NATIVE_INTAKE=1 and supplies the absolute
entry paths and SHA values for both external projects. Its runner verifies
the three checkouts. Run npm ci --ignore-scripts, npm test and then
node --test packages/kratt-orchestrator/test/integration/sovereign-drc-postgres.test.mjs.
Without the external checkouts the ordinary DRC test exercises internal roles
only. A missing database causes a skip. Neither case qualifies as native proof.
Run node scripts/uip-cross-language.mjs for the four language discovery vector.

## Binding and storage

The index in w03-contracts.mjs labels existing validators. A binding is a
sidecar over an existing payload. Legacy validators remain mandatory. The
FRAME host wire is restricted to CIA canonical compact UTF-8, NFC strings,
UTF-16 key order, safe integers, no duplicate keys, 24 levels and 65536 bytes.
The Python producer sends an ASCII subset. Only Python and JS consume that
host wire. UIP discovery has separate TS, Python, C++ and Rust vectors.

Apply 0005, 0006, 0009, 0010–0013, 0019, 0020 and 0021 in a fresh private
schema. The isolated run also installs 0007 and distinct role bindings.
Use the restricted grants in relativity-logins.mjs for a disposable schema.
GOLIATH consumes a signed, prebound TW4 nonce and stores the signed audit
receipt in one transaction. Duplicate observation challenges fail closed.
Recovery of an already accepted task needs live consent, evidence, admission,
and the same approved observation within its lifetime. No receipt is replaced.
A distinct ARHIDEKT fixture grant authorizes only the sandbox rate calculation.
GOLIATH verifies the OMEGA signature and recomputes the rate before delivery.

Issuance of a revocation and each protected append or acknowledgement take
the same grant-scoped transaction lock. READ COMMITTED is mandatory. A write
that already committed is final. A later revocation prevents subsequent effects.
A revoked or expired task may need manual reconciliation. This does not undo
past effects. Eight delivery attempts can be reserved. The next request
quarantines the undelivered outbox row. Acknowledged reads remain idempotent.
Retain tombstones. Do not delete, reset counters, or invent an acknowledgement.

## Scope limits

The sandbox supervisor owns a disposable CA and role keys. It supplies simulated
policy, authority and workload credentials. The measurements and process traffic
are real in the native run. Hardware trust, independent multi-host administration,
SPIRE, external production provenance and automatic service activation remain
outside the proof. The entrypoint manifests cover interpreted application files
and their Git trees. Reproducible binary builds require an independent build.
The evidence projection uses the existing evidence ledger with signed entries
and an externally retained head. Persist exported projections separately.
Production admission remains DENY. Rollback by discarding the private schema
and review branch after stopping the disposable processes.
