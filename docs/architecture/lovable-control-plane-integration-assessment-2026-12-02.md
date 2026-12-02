# Lovable KRATT FABRIC control-plane integration assessment

**Review date:** 2026-12-02  
**Project:** My Side Project  
**Project ID:** `559f12c2-8eb6-45a6-861b-e8d7ff6a0bf8`  
**Accepted project source:** `48c1e41c1a84bdf5e4d575afc63e75fa7182eab8`  
**Status:** PUBLISHED UI / PARTIAL BACKEND / EXECUTION ADAPTERS NOT FULLY BOUND

## Executive finding

The existing Lovable project is a legitimate starting point and must be preserved. It is published, the current accepted source is known, and Supabase PostgreSQL is enabled. The backend contains substantive Frame9, device, remote-bridge and PANDORA data structures and authenticated server functions.

This is not yet a unified operational KRATT/FABRIC engine. The project still labels execution adapters as unavailable, does not bind KRATT PrimeStore to durable job tables, and has multiple mock/synthetic UI modules. The presence of real database tables and server functions must not be generalized into claims that every ecosystem module is connected.

## Project and draft state

- Project: published; latest accepted source SHA `48c1e41c1a84bdf5e4d575afc63e75fa7182eab8`.
- Supabase cloud database: enabled.
- Draft `drft_01m8kyq4tnety8z2gzanfd658r`: label “KRATT FABRIC unified client-ready control plane — 2026-11-29”; status ready; base SHA matches the accepted source; preview build SHA `3e17e29e596faea262d75319fe8158d32cb6ed17`; files-only diff returned empty. Do not accept solely on status.
- A separate Wave 3 draft is also ready. A previously merged draft exists. Draft state is not the same as accepted project source.
- Workspace connector catalogue has enabled integration entries, but the MCP connector listing returned `is_connected:false` for the listed MCP servers and the custom connector inventory is empty. Catalogue availability is not evidence that a provider is connected to this application.

## Operational capability classification from the accepted source

| Component | Observed implementation | Honest classification |
|---|---|---|
| Supabase auth | Server middleware verifies bearer claims; server-only admin client uses service role | Implemented auth infrastructure |
| KRATT execution | `src/lib/kratt/prime/contracts.ts` and execution abstractions define contracts; no production executor/PrimeStore binding was found | CONTRACT_ONLY |
| PrimeStore | Interface/contract exists; no durable task/job/idempotency store is bound; memory implementation reports unavailable | NOT IMPLEMENTED / NOT BOUND |
| Execution adapters | `src/lib/platform/adapters.ts` returns `adapter-not-implemented` for placements | CONTRACT_ONLY / FAIL-CLOSED |
| Connector beacons | Require a server-side adapter and explicit evidence before live status | CONTRACT_ONLY |
| STEEL runtime | Not bound to a live STEEL engine in the examined registry/source | UNBOUND |
| AURA | Visualizer shell and simulated spectrum; audio/microphone sync not demonstrated | SIMULATED / UNBOUND |
| GOLIATH OS | No standalone operational GOLIATH OS repo confirmed; separate Goliath kernel source exists inside KRATT | UNBOUND |
| EdgeFlow | Registry labels it `MOCK_DEMO`; no real edge/device adapter found | MOCK_DEMO |
| PANDORA UI | `finance-sandbox.ts` labels its ledger synthetic-only | SYNTHETIC UI |
| PANDORA backend | Append-only table, trigger, hash-chain append function and manual order-confirmation call exist | REAL BACKEND STRUCTURE; ZERO LEDGER ROWS |
| FRAME.9 | Supabase persistence and server functions exist, but repository target is a separate legacy repo; most agent slots are not configured | PARTIAL / SOURCE CONFLICT |
| Device bridge | Pairing/device-token endpoints use server-side Supabase service client | IMPLEMENTED SERVER PATH; security hardening required |
| Remote Bridge | Signed, expiring credential flow and proposal review routes exist | IMPLEMENTED, but all stored links expired at audit time |

## Selected database evidence

Read-only queries were limited to schema metadata, policy/grant metadata and aggregate counts. No record payloads, names, credentials, device tokens, signatures, or raw user data were selected.

| Table | Rows | Interpretation |
|---|---:|---|
| `frame9_organizations` | 1 | Organization record exists |
| `frame9_factories` | 8 | Factory definitions exist |
| `frame9_members` | 1 | One owner membership exists |
| `frame9_agents` | 149 | 147 `NOT_CONFIGURED`, 2 `READY` |
| `frame9_executions` | 4 | All 4 currently stored rows are `VERIFIED` |
| `frame9_audit_events` | 8 | Audit records exist |
| `frame9_repo_snapshots` | 4 | All four stored snapshots refer to `3XTRINITY-CORPORATION/Frame.-9`, main, SHA `c1aa6e27e4f0088af40915986e473805054e7e93` |
| `devices` | 1 | Device row exists |
| `device_messages` | 1 | Message row exists |
| `device_heartbeats` | 1 | Heartbeat row exists |
| `device_pairings` | 2 | Pairing records exist |
| `remote_bridge_links` | 7 | All 7 were expired at audit time |
| `remote_bridge_proposals` | 0 | No proposals stored |
| `pandora_ledger` | 0 | No ledger entries stored |
| `audit_orders` | 3 | All 3 currently pending |
| `subscriptions` | 3 | Rows exist; not treated as proof of provider/payment health |

Aggregate counts and statuses do not prove successful external-agent work. The UI must report configured/ready/proven counts from the live rows, not display all 149 slots as operational agents.

## FRAME.9 source mismatch

The Lovable code sets:
```ts
const REPO = "3XTRINITY-CORPORATION/Frame.-9";
```

This is not the personal development repository `antonioportfelli-boop/FRAME.9`, nor the three-file organization placeholder `3XTRINITY-CORPORATION-AND-SOFTWARE/FRAME.9`.

The third repo exists and has 169 recursive tree entries; the personal FRAME.9 repository has 837. Only ten paths overlap, and only one shared blob is identical. The repo target must be an explicit configuration with an owner-approved mapping before the control plane can claim it reflects the personal FRAME.9 development source.

## Security and integrity findings

### P0 — PANDORA order/ledger consistency

The `pandora_ledger` migration creates:
- an append-only table with unique order and sequence constraints;
- an UPDATE/DELETE blocking trigger;
- an administrator-only SELECT RLS policy;
- a security-definer `append_pandora_entry(uuid)` procedure;
- an advisory transaction lock for hash-chain sequence allocation;
- EXECUTE permission restricted to `service_role`.

The manual admin order-confirmation server function marks an order paid and calls `append_pandora_entry`. If append fails, it only logs the error and continues. It can return success with a paid order that has no ledger entry. The current three orders are pending and the ledger is empty, so this audit did not establish that this failure has occurred. Repair should use a transaction/RPC that makes paid-state and ledger append atomic or provide a durable reconciliation state with retry and an explicit failure response.

### P1 — one-time device pairing is not atomic

`enrollDevice` checks `used_at`, inserts a device, then updates `used_at` on the pairing. Those steps are separate requests. Concurrent requests using the same valid pairing token can race before the used flag is recorded. Replace this with a single atomic claim operation (e.g. conditional UPDATE ... WHERE used_at IS NULL AND expires_at > now() RETURNING) and create the device in the same transaction/RPC. Add a concurrency test proving a token can enrol at most one device.

Device heartbeat/message endpoints use a device token hash for authentication and server-side service-role access. Payload size, shape/depth, channel allowlist and hash comparison need explicit hardening tests. Pairing creation and device overview are separately protected by authenticated admin checks.

### P1 — remote proposal count / optimistic update integrity

- `submitRemoteBridgeProposal` performs idempotent upsert, then increments `proposals_count` without checking whether the optimistic update succeeded. Replays with the same idempotency key may increment the count despite returning an existing proposal; concurrent submissions may race the cap.
- `reviewRemoteBridgeProposal` compares file version/hash before updating, but does not check the affected-row result of the conditional update before writing a version record and final proposal status.

Move proposal cap, idempotency and file-version compare-and-swap into atomic database procedures/transactions. Test replay, concurrent cap and stale approval conflict.

### P1 — predictable HMAC fallback

`src/lib/divine/core.server.ts` uses `GOLIATH_SHIELD_SALT` with a literal development fallback. Production must fail closed when this signing secret is absent; the development fallback must be guarded to local-only execution and must never be accepted in production. No secret values were read.

### P1 — FRAME.9 target configuration

The hard-coded legacy `Frame.-9` repository and a GitHub integration badge based on environment-variable presence are not adequate proof that the intended repository is connected. Make the repository owner/name explicit and show connection status only after a read-only authenticated probe tied to the configured identity and exact SHA.

## RLS interpretation

RLS is enabled on the examined domain tables. `frame9_agents`, `frame9_executions`, and `frame9_audit_events` have member/role SELECT policies. PANDORA has administrator SELECT. Remote bridge tables have administrator ALL policies. Device and general audit tables have no authenticated/anon policies; the application accesses them through server-side service-role functions.

Absence of user-facing policies is fail-closed under RLS for ordinary API roles, but service-role code bypasses RLS. Consequently, every server function that uses the service client must retain its own authentication, ownership, role and token checks. Do not add broad user policies to “fix” the absence without a per-table threat model.

## Integration build sequence

1. Keep the existing Lovable project and accepted commit as the UI base; do not accept empty/stale drafts automatically.
2. Create a versioned runtime-adapter interface for KRATT PrimeStore, execution, STEEL, FRAME.9, AURA, GOLIATH, EdgeFlow and external providers.
3. Require each adapter to expose identity, health/evidence, capability declarations, lifecycle, authorization context, idempotency, cancellation and provenance.
4. Bind only the verified FRAME.9 repo after owner decision.
5. Implement atomic database operations for PANDORA, device pairing and remote proposal review.
6. Add integration tests with isolated data and negative authorization cases.
7. Keep mocks clearly labelled and unable to set a live/verified beacon.
8. Correlate any Netlify preview to exact repository, branch and tested SHA before claiming integration.

## Audit limitations

This assessment did not write to the Lovable project or database. No DDL, DML, migrations, secrets, connector links, permissions or deployment settings were changed. It did not run live device enrolment, send messages, post a remote proposal, mutate the ledger, create a paid order, or call external GitHub write APIs from the Lovable app.

Rollback: documentation-only feature-branch change. No runtime or database rollback is required.
