# SOVEREIGN FABRIC P0.6 — Distributed Runtime Convergence

Scope: explicitly enabled, loopback-only, disposable PostgreSQL sandbox. The six
roles are independently launched Node processes from this repository, not
independent external repositories or production services. FRAME.9 is a separate
sandbox client process. The transport topology is a sandbox RPC composition,
not approval of additional P0 production registry edges.

## Composition and boundaries

FRAME client (root grant externally signed) -> GOLIATH gateway (own key) ->
CERBERUS / TÖEPÄRA / PANDORA (separate processes and separate signing keys) ->
CERBERUS native OMEGA grant after full GEB verification -> OMEGA worker
(existing PostgreSQL fenced GEB runtime) -> JACKBOT reader (fresh verified
journal). The gateway checks the event binding before returning a result.

Every RPC uses TLS 1.3, CA verification, exact client certificate fingerprint
allowlists and server certificate pins. Only fixed loopback host endpoints in
trusted local config are accepted; no request-supplied URLs. Canonical bounded
messages and explicit role/op gates reject malformed requests. The transport
certificate and application Ed25519 identity are distinct; both are provisioned
by the trusted host. This is not deployment of the external ETHER.NET9 product.

Each process receives only its own private keys in an owner-only config file;
the CI provisioner holds ephemeral keys. Production secret storage, OS-user
isolation, certificate lifecycle and remote CA issuance are not implemented.
The configured evidence allowlist contains synthetic preapproved fixture evidence
for the sandbox; TÖEPÄRA checks exact digests and shape, not real external facts.
PANDORA checks a one-unit compute bound; actual durable reservation remains the
existing OMEGA account. No real finance or provider call.

Trust floor: locally persisted per role, monotonic snapshot revision and digest,
exclusive update lock and fsync/rename. A stale or equal-revision divergent
snapshot is blocked. An interrupted floor write can require operator review.
The host directory, snapshot authenticity and revision provisioning are trusted;
no distributed consensus, anti-rollback hardware, hot reload or atomic
fleet-wide rotation. Test rotates the OMEGA snapshot to revoke the old GOLIATH
signing key and refuses rollback on a fresh process.

Persistence: reuse existing journal reservation/claim/settlement and JACKBOT
event projection; no independent durable ingress queue, external publication,
delivery acknowledgement or exactly-once external effects. A process loss
after settlement permits authenticated replay only within proof lifetime;
uncertain claims remain fail-closed under existing OMEGA recovery rules.
Gateway itself is stateless. Telemetry reports process-local aggregate counts,
not durable OBSERVATORY ingestion.

## Verification

Run from the repository root after npm ci against disposable loopback PostgreSQL:
node --test packages/kratt-orchestrator/test/integration/sovereign-drc-postgres.test.mjs

Uses ephemeral CA/role certs, keys, isolated schema and actual child processes.
Checks valid chain, unknown client cert, wrong server pin, no client cert,
tampered evidence, budget rejection, one settlement and event, SIGKILL of three
services and replay after fresh processes, telemetry, revoked key and durable
revision rollback. Existing PostgreSQL 16 and 17 workflows require zero skips
and the explicit multi-process marker. CI evidence must be read on exact head.

## DRC work packages

| ID | Implemented scope |
|---|---|
| DRC-01 | Separate sandbox GOLIATH role gateway |
| DRC-02 | Separate CERBERUS role with KRATT policy and native signed grant |
| DRC-03 | Separate TÖEPÄRA role with pinned evidence digest |
| DRC-04 | Separate PANDORA role with signed compute cap; OMEGA reserves |
| DRC-05 | Separate OMEGA process using existing leased GEB |
| DRC-06 | Separate JACKBOT reader using existing verified durable event |
| DRC-07 | Local pinned TLS 1.3 mutual authentication; external ETHER.NET9 not connected |
| DRC-08 | Separate sandbox FRAME client; external FRAME.9 repo not connected |
| DRC-09 | Ephemeral per-role provisioning harness and owner-only config |
| DRC-10 | Per-role durable revision floor, staged revocation/restart test |
| DRC-11 | Existing durable journal and local event projection; new queue/outbox absent |
| DRC-12 | Process restart/replay with existing OMEGA fencing and recovery |
| DRC-13 | Aggregate authenticated process-local telemetry; OBSERVATORY service absent |
| DRC-14 | Actual multi-process integration test |
| DRC-15 | Existing PG16/17 CI gates; cross-repository runtime remains unverified |

Base 32ab009c47c2c9cedb899ed77edf92ff92458cad. No external repositories modified.
PR #137 authentic NEXUS history recovery remains unresolved. No automatic merge,
production admission or live financial operations.
