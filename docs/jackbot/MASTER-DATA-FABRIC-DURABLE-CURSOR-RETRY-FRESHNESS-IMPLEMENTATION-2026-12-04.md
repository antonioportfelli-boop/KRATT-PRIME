# JACKBOT Durable Cursor, Retry & Source Freshness — Implementation Record

**Date:** 2026-12-04  
**Project:** 3XTRINITY SOFTWARE / KRATT PRIME  
**Workstream:** JACKBOT data fabric — post-pagination hardening  
**Status:** Implementation committed to the existing feature branch; verification level is determined by exact-HEAD CI, not by this document alone.

## 1. Starting checkpoint and live repository reconciliation

The user-supplied checkpoint was re-read against GitHub before writing.

| Item | Verified state at audit |
|---|---|
| Repository | \`antonioportfelli-boop/KRATT-PRIME\` |
| Existing feature branch | \`feature/kratt-5x-runtime-v3-reconciled-2026-12-03\` |
| Feature SHA before this work | \`0f1d752949e3b4602f25d52ca0878474df2d9135\` |
| Main SHA before this work | \`31dea6617c346596626369bafd54205763e97f4e\` |
| PR #91 | **CLOSED / MERGED**, not OPEN / DRAFT |
| PR #91 merge time | \`2026-12-04T10:08:36Z\` |
| Merge commit parents | Prior main \`65de35bab758e52c2afb3884204b964e30320162\`; feature \`0f1d752949e3b4602f25d52ca0878474df2d9135\` |
| Prior exact-HEAD checks | Seven workflows reported SUCCESS on \`0f1d752\`; Node 22 CI run #1129 |
| Main merge verification | Main CI run #1130 reported SUCCESS |

**Reconciliation decision:** PR #91 was already merged before this implementation began. The branch was therefore treated as the continuation target, not as an open PR. No PR was merged by this work. No new PR was opened. No write was made to \`main\`; no production deployment or migration was performed.

## 2. Verified defects and root causes

1. The read-only HTTP adapters persisted page evidence and page results, but the continuation response still exposed a numeric page checkpoint. A worker restart therefore had no durable, request-bound continuation reference.
2. The provider host resolved only the top-level result reference and treated the first page as the complete operation result. Per-page evidence existed at the adapter boundary but was not propagated through the governed bridge and JACKBOT host.
3. Outbox retry scheduling was split between the generic worker and the JACKBOT synchronous host path. Retry-After metadata was not propagated through the orchestrator, and the host retry path did not use bounded jitter or terminal-error classification.
4. Source observation, page success, completed ingestion and evidence expiry were not represented as one persistent source-freshness state.
5. PostgreSQL outbox and PrimeStore existed; a separate durable cursor/page/freshness persistence contract was missing. The implementation extends the existing database boundary and does not create another outbox.

## 3. WP-01 — Durable cursor lifecycle

### Implemented

- Added \`packages/kratt-core/src/postgres-jackbot-ingestion-store.mjs\`.
- Added migration \`packages/kratt-core/migrations/0004_jackbot_durable_ingestion.sql\`.
- Added \`packages/kratt-core/test/postgres-jackbot-ingestion-store.test.mjs\`.
- Extended \`packages/kratt-orchestrator/src/adapters/read-only-http-adapters.mjs\`.
- Extended \`packages/kratt-orchestrator/src/adapters/governed-read-only-http-bridge.mjs\`.
- Extended \`packages/kratt-orchestrator/src/jackbot-provider-host.mjs\`.
- Added adapter and cursor-store regression tests.

### Cursor identity and binding

A cursor is bound to principal, provider, provider account, operation, resource type, exact target, original task ID, canonical request digest, stable binding digest and source reference. The adapter never accepts a caller-provided URL or endpoint from a cursor. The provider base URL, path builder, method and pagination-link validation remain provider-owned and GET-only.

The cursor reference is 256-bit cryptographically random base64url data. The database stores its SHA-256 lookup hash and the raw opaque reference in a **server-side cursor table** so that a new process can recover the continuation handle. The raw handle is not a provider credential and is not returned by source-freshness reports. Database permissions for this table must be restricted to the trusted JACKBOT runtime role; migration execution and role grants are deliberately separate, DBA-reviewed operations.

### Lifecycle

- \`CURSOR_CREATED → CURSOR_ACTIVE\`: a worker acquires a database lease.
- \`CURSOR_ACTIVE → CURSOR_ADVANCED\`: a page's evidence and result have been persisted, then the page checkpoint and source observation are committed.
- \`CURSOR_ADVANCED → CURSOR_ACTIVE\`: a subsequent worker acquires the next page under a new fencing token.
- \`CURSOR_ACTIVE/CURSOR_ADVANCED → CURSOR_COMPLETED\`: the final page and completion checkpoint commit atomically.
- \`CURSOR_ACTIVE/CURSOR_ADVANCED → CURSOR_RETRYABLE\`: a recoverable failure releases the current lease without advancing the page.
- Any nonterminal cursor may be principal-bound revoked to \`CURSOR_BLOCKED\` or invalidated to \`CURSOR_INVALID\`.
- An expired cursor transitions to \`CURSOR_EXPIRED\` when next acquired.
- A currently held lease is returned as \`CURSOR_BLOCKED / CURSOR_LEASE_HELD\`; an expired lease may be reacquired with a larger fencing token.
- Completed, expired, blocked and invalid cursors cannot be resumed.

Malformed, missing, mismatched or tampered cursor handles are denied. A mismatch does not mutate the stored cursor, preventing an untrusted caller from invalidating another caller's cursor.

### Crash and duplicate guarantees

For each page, the adapter persists evidence first, then the page result, and only then asks the cursor store to commit the page row, next-page checkpoint, cursor state and freshness update in one PostgreSQL transaction. Evidence or result persistence failure never advances the cursor.

Page rows are append-only and unique by cursor hash plus page number. Repeated page commits with matching digests and references are idempotent under the current fenced lease; conflicting page content is rejected. A crash after the cursor transaction commits but before the caller receives the response is recovered from the persisted page checkpoint. A crash before the transaction commits leaves the prior page checkpoint intact; the evidence/result stores must honor the existing deterministic page idempotency key on retry.

The adapter's durable mode rejects legacy numeric \`constraints.page\` continuation. When no durable store is configured, the prior bounded numeric pagination path remains available for compatibility, but JACKBOT's host does not report an incomplete continuation as a complete dataset.

## 4. WP-02 — Retry and backpressure

### Implemented

- Extended \`packages/kratt-core/src/outbox-worker.mjs\` with validated retry policy inputs, deterministic injected clock/random sources, bounded exponential delay, capped jitter and Retry-After floor.
- Extended \`packages/kratt-core/src/postgres-outbox-store.mjs\` so \`retryOutbox\` accepts an optional bounded \`retryAt\` timestamp, while retaining the prior delay as a compatibility fallback.
- Extended \`packages/kratt-orchestrator/src/orchestrator.mjs\` to expose only a safe bounded failure code, retryability boolean and capped Retry-After milliseconds from a failed adapter handler. Private exception contents are not returned.
- Extended the JACKBOT host retry path with the same bounded scheduling rules and terminal-error handling.
- Added deterministic worker and provider-adapter tests for numeric and HTTP-date Retry-After, jitter bounds, caps, terminal auth errors and invalid injected randomness.

The worker does not sleep inside a request. Retry time is stored in the existing outbox \`available_at\` field. The maximum accepted Retry-After hint is one hour. Default retry settings are 1 second base, 1 hour cap and ±20% jitter. The provider/account rate limiter remains the existing trusted dependency and is consumed on each provider page.

### Error contract

Stable codes remain bounded (uppercase code alphabet, maximum 96 characters). 429, 5xx, timeout and network errors remain retryable. Authentication/authorization, missing resource, invalid response/content type and invalid pagination metadata are terminal by default. Explicit adapter \`retryable\` metadata takes precedence. Cancellation, worker lease loss and persistence failures retain their existing governed failure paths.

### Backpressure and remaining limits

Page count, per-page response bytes and per-task total response bytes remain bounded in the adapter. Provider/account rate-limit consumption is retained. Existing outbox claims and leases bound worker batches. **A separate cross-process semaphore for maximum concurrent requests by provider/account, a global pending-task quota and a dedicated queue-saturation dashboard were not introduced in this work package.** They remain dependent on the configured rate limiter, outbox admission policy and worker deployment limits and need explicit operational configuration before high-volume production use.

## 5. WP-03 — Source freshness and provenance

### Implemented

The PostgreSQL source-freshness record persists source/provider/account/target/operation, last successful request and page times, last complete ingestion time, last failure time and bounded error code, last evidence reference, active cursor/checkpoint, freshness threshold, evidence expiry, pagination-completion flag, enablement and update time.

Freshness states are independently computed:

- \`UNKNOWN\`: no successful page has ever been observed or policy metadata is invalid.
- \`FRESH\`: latest successful ingestion is complete, within its threshold, and evidence has not expired.
- \`AGING\`: data is nearing the threshold or recent ingestion is partial.
- \`STALE\`: a complete successful ingestion is beyond the aging window, or partial data is too old.
- \`UNAVAILABLE\`: source is disabled or the last failed attempt is at least as recent as the last successful page.
- \`REVALIDATION_REQUIRED\`: the last evidence expiry has passed.

A partial page read never promotes the source to \`FRESH\`. Only a page committed with no next page sets pagination complete and records last-complete-ingestion time. A later failed read changes availability without deleting the last successful evidence reference.

Every committed page has a result reference, evidence reference, request digest, response digest, page number, observation timestamp and next-page checkpoint. The host now resolves and processes every page reference; event provenance uses the page-specific evidence/result pair rather than only the first page.

## 6. WP-04 — PostgreSQL persistence adapter

The migration adds three non-destructive tables: cursor records, append-only page records, and source-freshness records. It adds indexes for cursor recovery and freshness lookup, a unique logical cursor/page constraint, lease/fencing columns, and triggers that reject update/delete of page evidence references.

The new store uses the repository's PostgreSQL pool contract, transactions, \`SELECT … FOR UPDATE\`, lease owner/token checks and fencing generations. No production database URL, production schema, secret or role has been changed.

**Verification limit:** current regression tests use a deterministic PostgreSQL-pool contract fake. A live PostgreSQL instance was not available for this run. Therefore database provisioning, role grants, actual engine SQL compatibility, transaction isolation under load, migration apply/rollback and production retention jobs remain **NOT VERIFIED**. The migration was not executed.

## 7. Wiring and activation

The JACKBOT provider host accepts an explicit \`ingestionStore\` dependency. Create it from the already approved server-side PostgreSQL pool with \`createPostgresJackbotIngestionStore(pool)\`, after the migration and role grants have been separately reviewed and applied in an authorized non-production environment. No automatic database discovery, credential lookup or migration execution was added.

Without that dependency, the previous bounded adapter mode is preserved; durable-cursor activation must not be claimed merely because the code is present.

## 8. CI, verification levels and final repository evidence

Verification levels are intentionally distinct:

- \`CODE_PRESENT\`: implementation is in the repository tree.
- \`UNIT_TESTED\`: targeted automated tests pass.
- \`CI_TESTED\`: the exact commit SHA's required repository workflows pass.
- \`INTEGRATION_TESTED\`: real PostgreSQL/provider integration has run in an authorized test environment.
- \`EXTERNALLY_VERIFIED\`: external provider account/project/data state has been independently confirmed.

The CI workflow now includes the existing feature branch in its push trigger so Node 22 tests, typecheck and build run for this work. Do not infer a passing result from previous checkpoint runs. Record the exact new commit SHA and its workflow run IDs/statuses after GitHub finishes the run.

**Exact implementation parent:** \`0f1d752949e3b4602f25d52ca0878474df2d9135\`.  
**Main baseline observed before branch update:** \`31dea6617c346596626369bafd54205763e97f4e\`.  
**Final feature HEAD and exact-HEAD CI status:** recorded in the execution response after the protected branch update.

## 9. Security review

- Provider URLs remain fixed by provider definitions; redirects remain rejected; method remains GET.
- Provider credentials remain resolved server-side and are not placed in cursor rows, page records, freshness records or retry metadata.
- Cursor lookup is hash-indexed; a raw opaque reference is retained only in the server-side cursor table for recovery. Restrict SELECT permissions to the trusted runtime role and exclude this column from all telemetry and reporting.
- Each continuation revalidates principal/provider/account/operation/resource/target/request-shape and the current outbox intent.
- Evidence and result references are page-specific. No provider payload or raw exception detail is added to telemetry.
- Cursor advancement requires the current lease token and fencing generation.
- Retry timestamps are bounded to the next hour; no indefinite in-request sleep.
- Read/write authority is unchanged. These adapters expose no provider write scope.
- No arbitrary URL, remote command execution, external MCP endpoint, production network listener or privileged runtime capability was enabled.

## 10. Not completed in this stage / blockers

1. Live PostgreSQL integration, migration apply/rollback, DB role grants and transaction/concurrency testing.
2. Cross-process provider/account concurrency semaphore and global queue admission quotas.
3. Full nine-category JACKBOT report-generation interface and durable ingestion execution-history API.
4. STEEL authenticated receiver implementation and real device/network integration (WP-07).
5. Authenticated allowlisted MCP read-only transport (WP-08); remote external access remains disabled.
6. Full ecosystem contract verification across FRAME.9, GOLIATH OS, AURA/LOVABLE and PANDORA.
7. External provider state verification after durable cursor activation.
8. Exact-head CI completion for the commit produced by this work, to be recorded after the branch update.

## 11. Change inventory

- \`packages/kratt-core/src/postgres-jackbot-ingestion-store.mjs\`
- \`packages/kratt-core/migrations/0004_jackbot_durable_ingestion.sql\`
- \`packages/kratt-core/test/postgres-jackbot-ingestion-store.test.mjs\`
- \`packages/kratt-core/src/outbox-worker.mjs\`
- \`packages/kratt-core/src/postgres-outbox-store.mjs\`
- \`packages/kratt-core/test/outbox-worker.test.mjs\`
- \`packages/kratt-orchestrator/src/adapters/read-only-http-adapters.mjs\`
- \`packages/kratt-orchestrator/src/adapters/governed-read-only-http-bridge.mjs\`
- \`packages/kratt-orchestrator/src/orchestrator.mjs\`
- \`packages/kratt-orchestrator/src/jackbot-provider-host.mjs\`
- \`packages/kratt-orchestrator/test/read-only-http-adapters.test.mjs\`
- \`packages/kratt-orchestrator/test/jackbot-provider-host.test.mjs\`
- \`.github/workflows/ci.yml\`



## 12. Addendum — source-creation serialization and rollback

Cursor creation now holds a transaction-scoped PostgreSQL advisory lock over the principal/provider/account/operation/resource/target/binding tuple while it checks for an existing resumable cursor and inserts a new one. This closes the race in which two fresh poll tasks could otherwise create parallel cursors for the same bound source. A repeated same-task insert remains protected by the unique constraint and \`ON CONFLICT DO NOTHING\`.

Application rollback is deliberately non-destructive: disable the optional host \`ingestionStore\` dependency and revert the application commit; retain the additive cursor/page/freshness tables and records. Do not drop the tables as part of application rollback. Any later data removal requires a separately reviewed retention decision, backup and explicitly authorized cleanup migration.

The raw opaque \`cursor_ref\` field must be readable only by the trusted JACKBOT runtime database role. This migration does not invent role names or alter grants; least-privilege grants must be reviewed and applied separately in an authorized non-production environment before enabling durable cursor mode.


## 13. Exact-HEAD verification evidence — 2026-12-04

The following seven workflow runs completed successfully on the code-bearing feature-branch SHA \`15d51bfef34fd3657ca1a0e4cd85dcdafa6d367b\`:

| Workflow | GitHub Actions run | Result |
|---|---:|---|
| KRATT PRIME CI — core contract tests + app typecheck/build | 47319237353 | SUCCESS |
| KRATT Linux Operations contract tests | 47319237413 | SUCCESS |
| Node 22 CI — test, typecheck, build | 47319237504 | SUCCESS |
| KRATT hardening checks | 47319237453 | SUCCESS |
| GOLIATH Kernel Rust checks | 47319237437 | SUCCESS |
| KRATT performance integration benchmark | 47319237448 | SUCCESS |
| KRATT PRIME 5x Runtime v3 contract checks | 47319237323 | SUCCESS |

All workflow runs above report the exact same head SHA. The CI push triggers for the existing feature branch were aligned so the security, core, Linux Operations, GOLIATH, performance and 5x Runtime workflows execute on the branch; Linux and GOLIATH also include \`docs/jackbot/**\` in their paths so a later implementation-report update is validated.

### Dependency audit artifact

Hardening run \`47319237453\` uploaded artifact \`npm-audit-15d51bfef34fd3657ca1a0e4cd85dcdafa6d367b\` (artifact ID \`15832278514\`). The JSON report recorded:
- info: 0
- low: 0
- moderate: 0
- high: 0
- critical: 0
- total: 0 vulnerabilities

### Performance artifact

Performance run \`47319237448\` uploaded artifact \`kratt-wave4-1-benchmark-15d51bfef34fd3657ca1a0e4cd85dcdafa6d367b\` (artifact ID \`15832561423\`). It contains 16 profiles across evidence-record counts 1, 8, 32 and 128 and concurrency levels 1, 4, 16 and 64. Each profile reports 75/75 successful operations, zero errors and a verified audit chain. Observed throughput ranged from approximately 47.46 to 500.56 validated operations/second; observed p95 latency ranged from approximately 3.15 ms to 528.88 ms.

**Benchmark scope limitation:** the benchmark explicitly used a mock provider, temporary local SQLite WAL storage and ephemeral Ed25519 keys. It did not exercise the new PostgreSQL cursor adapter, live provider pagination, network retries or PostgreSQL outbox retry worker. The benchmark is integration/performance evidence for the existing authorized-dispatch profile, not proof of live durable-ingestion integration.

### Verification level and external dependencies

- Source code and migrations: \`CODE_PRESENT\`.
- Focused regression tests and the repository-wide Node 22 contract suite: \`UNIT_TESTED\` and \`CI_TESTED\` at the exact code-bearing SHA above.
- Security, Linux Operations, GOLIATH and performance workflow coverage: \`CI_TESTED\` at the same SHA.
- Live PostgreSQL engine, migration application/rollback, runtime database-role grants and concurrent SQL behavior: **NOT VERIFIED**.
- Real external provider project/account/source state after durable cursor activation: **NOT VERIFIED**.
- Production provisioning, migration or deployment: **NOT PERFORMED**.

The report was written as a follow-on documentation change after the implementation SHA and the above seven results had been verified. The feature branch remains the sole write target; main was not advanced by this implementation.


## 14. Multi-account source isolation hardening

The source reference is now a deterministic SHA-256 identity over provider, provider account reference, operation ID, resource type and exact target. This prevents two connected accounts that can read the same repository/site/project from overwriting each other's source-freshness record. The original components remain stored in the freshness row for explainability; the external reference is opaque and contains no credential data.

Cursor idempotency uniqueness now includes principal, provider, provider account, operation, resource type, target, original task and binding digest. The store's conflict-resolution query uses the same complete key. Cursor page commits also recheck cursor expiry in the transaction, so a cursor whose TTL elapsed during an in-flight provider request cannot advance even when the worker lease is still valid.

Regression tests cover account-separated source identities and expiry revalidation at commit time.


## 15. Final code revision and exact-HEAD CI evidence

The final implementation code revision after source/account isolation hardening is:

- **Code HEAD:** \`3c63ffd00755656986e42401bd9219745229869d\`
- **Parent:** \`040edf883b03b31ab3b7464fc4a069750e7a301a\`
- **Feature branch:** \`feature/kratt-5x-runtime-v3-reconciled-2026-12-03\`
- **Main at final code verification:** \`31dea6617c346596626369bafd54205763e97f4e\` (unchanged)
- **PR #91:** already CLOSED / MERGED before this work; merge commit remains \`31dea6617c346596626369bafd54205763e97f4e\`.

All seven relevant GitHub Actions workflows completed successfully on the exact code HEAD \`3c63ffd00755656986e42401bd9219745229869d\`:

| Workflow | Run ID | Result |
|---|---:|---|
| KRATT hardening checks | 47320055733 | SUCCESS |
| KRATT PRIME CI | 47320055741 | SUCCESS |
| KRATT Linux Operations contract tests | 47320055793 | SUCCESS |
| KRATT performance integration benchmark | 47320055825 | SUCCESS |
| KRATT PRIME 5x Runtime v3 contract checks | 47320055748 | SUCCESS |
| GOLIATH Kernel Rust checks | 47320055827 | SUCCESS |
| Node 22 CI (typecheck + build) | 47320055736 | SUCCESS |

### Exact-HEAD security and performance artifacts

Hardening run \`47320055733\` uploaded artifact \`npm-audit-3c63ffd00755656986e42401bd9219745229869d\` (artifact ID \`15833625010\`). The artifact was inspected and recorded:
- info: 0
- low: 0
- moderate: 0
- high: 0
- critical: 0
- total vulnerabilities: 0

Performance run \`47320055825\` uploaded artifact \`kratt-wave4-1-benchmark-3c63ffd00755656986e42401bd9219745229869d\` (artifact ID \`15833365742\`). All 16 profiles in the artifact identify the exact code SHA above and report 75/75 successful operations, zero errors and \`audit_chain_ok=true\`. Recorded throughput spans approximately 47.86–494.44 successful validated operations/second; recorded p95 latency spans approximately 3.31–521.87 ms.

The benchmark is still a mock-provider, temporary local SQLite WAL, ephemeral-key authorized-dispatch profile. Its reports explicitly do not measure PostgreSQL outbox processing, queue wait/admission, governed worker lease, cross-process/multi-host coordination, cancellation/crash recovery or real external provider latency. It is not PostgreSQL durability or live provider integration evidence.

The code HEAD \`3c63ffd...\` is therefore **CI_TESTED**, while live PostgreSQL engine behavior, migration apply/rollback, database role grants and external provider source state remain **NOT VERIFIED**.
