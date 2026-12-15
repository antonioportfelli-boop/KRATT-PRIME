# SOVEREIGN FABRIC P0.5 — Governed Execution Bridge

Scope: explicitly enabled disposable PostgreSQL sandbox only; one deterministic local rate capability. No financial operations, provider calls, network dispatch, production provisioning, new orchestration engine or new ledger schema.

## Runtime composition

GOLIATH discovery -> P0.4 UIP signature/challenge check -> P0.3 CIA grant, CERBERUS policy-context, TÖEPÄRA evidence-set and PANDORA budget attestations -> existing KRATT policy -> exact OMEGA task mapping -> independent OMEGA signed grant -> existing leased phase II/III PostgreSQL runtime -> durable reservation/claim/settlement and JACKBOT local event -> signed phase III evidence and computation verifier.

The bridge does not reinterpret proof-only DENY as authorization. It separately requires the native OMEGA signed grant (the bridge never mints it). Only the host can configure authority, keys, account, capacity, lease, policy, trust snapshot, expected challenge and source pins. Request cannot specify a connection, signer, arbitrary function or capability. The account must be sandbox-prefixed and tenant-bound; database name must be kratt_inference_test. This name is a guard, not an isolation or authentication guarantee. Pool credentials, privileges and dedicated database remain host responsibilities.

Canonical wire framing rejects duplicate keys. CIA task constraints bind rate inputs, challenge, OMEGA source and policy. UIP challenge equals CIA nonce and native OMEGA grant nonce; stable tenant/task identity binds idempotency. Correlation ID includes digest of both signed packets, binding the native grant to them. PANDORA compute reservation ID is deterministic per tenant/task and only one compute unit is allowed. Existing journal serializes account capacity and nonce admission with reservation and uses fenced transactions per append. It does not make the entire lifecycle one SQL transaction or provide exactly-once remote effects. Native grant expiry may not exceed the earliest signed proof expiry. Revocation of CIA trust after submission requires host-level lifecycle integration; native OMEGA authority rechecks its own validity. Local signed evidence is reproducible computation proof, not independent external truth or durable signature storage; regenerated after journal verification.

## Test instructions

npm ci
node --test packages/kratt-orchestrator/test/sovereign-geb.test.mjs
node --test packages/kratt-orchestrator/test/integration/sovereign-geb-postgres.test.mjs

Integration tests use existing poolFor guard, unique disposable schemas, migrations 0005 and 0006, ephemeral signing keys, actual lease/journal and existing kernel. Dedicated CI provisions postgres:16 and passes its service container ID for a controlled restart; it rejects skipped tests and requires changed postmaster start time plus identical receipt and entries. Never point these tests at a shared or production database. Synthetic upstream authority attestations are fixture signatures, not external services.

## Package mapping

| GEB | Implementation scope |
|---|---|
| 01 | Existing KRATT policy + signed CERBERUS context |
| 02 | Signed evidence-set check + existing phase III verification |
| 03 | Existing PG fencing lease and OMEGA runtime |
| 04 | One-unit signed compute budget + durable existing reservation |
| 05 | Existing JACKBOT local projection from settlement, not remote outbox |
| 06 | Existing journal task reservation/claim lifecycle, no independent inbox |
| 07 | Existing PG transaction and nonce-bound admission; not single transaction across lifecycle |
| 08 | Tenant/task stable ID and existing nonce/idempotency within journal |
| 09 | Existing durable settlement and signed phase III attestation |
| 10 | Signed GOLIATH request mapping; independent runtime not connected |
| 11 | No independent FRAME.9 agent; P0.4 remains available |
| 12 | No mutual TLS or ETHER.NET9 channel |
| 13 | Adversarial tests including invalid signatures and commit acknowledgement fault |
| 14 | Reopen/replay and disposable database restart test |
| 15 | Dedicated sandbox CI, not full cross-repository deployment |

Base df347071c479245590ad1d2ae5b126f38ad56cf4. Authentic OMEGA VI/NEXUS history recovery still blocked under PR #137; no substitute history. PR #136 untouched. Production admission remains disabled. No automatic merge.
