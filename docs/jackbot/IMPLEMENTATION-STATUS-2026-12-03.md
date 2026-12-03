# JACKBOT v2.0 implementation slice — 2026-12-03

This change extends the existing PR #89 feature branch. It is an additive first implementation slice, not a claim that the full ecosystem is already connected.

## Added

- Append-only normalized metadata event store with strict schema, digest/evidence references, deduplication, filters and bounded pagination.
- Provider-host integration hook that persists normalized GitHub/GitLab metadata before the STEEL delivery acknowledgement when an event store is injected.
- Evidence-provenance graph with constrained entity/relation types, durable journal replay and refusal of unsupported dependency edges.
- Deterministic analysis engine for stale sources, missing source/repository inventory, conflicting event digests, failed CI states and unsupported verified/deployed claims.
- Versioned JSON report generation and append-only report storage.
- Safe Markdown report renderer.
- Authenticated GET-only information API with per-principal rate-limit contract, explicit read/security scopes, correlation IDs and redaction.
- MCP-compatible fixed read-tool registry with no arbitrary URL, shell, SQL or repository write interface.
- Local server injection point for the information API; the default local console returns 503 for information endpoints until an authenticated host is configured.
- Corrected the default STEEL target from the empty personal repository to the non-empty organization repository.
- Unit and integration contract tests for the new modules and host persistence hook.

## Still not established

- A real provisioned PostgreSQL host, credentials and independent provider evidence verifiers.
- JACKBOT runtime polling against live GitHub/GitLab through the provider host (the account connector audit is separate evidence).
- A deployed STEEL receiver. The STEEL organisation repository uses TanStack Start conventions; a Nitro route must not be inserted without reconciling its actual server runtime.
- A public TLS endpoint or ChatGPT connector/MCP JSON-RPC server.
- A live scheduler, external webhooks or production deployment.
- Full commit/workflow/pipeline/deployment/security-alert coverage across every project.

## Acceptance boundary

This slice is operational code plus test contracts. It becomes an externally verified service only after a trusted host injects and verifies the required providers/stores, end-to-end retrieval succeeds at an exact commit, and the relevant CI and external tests pass. It does not authorize actions or enable provider writes.


## Live implementation refresh — 2026-12-03 20:40 UTC

Current source reconciliation:
- `main`: `8058588b2155b706de014f7f44d65cde433cec89`.
- PR #89 exact implementation head: `fe348cde43ffbbd341f89b7d70695ca9e544b342` (28 commits, 43 changed files), OPEN / DRAFT / UNMERGED.
- Exact-head workflows all PASS: CI 47198627102; KRATT PRIME CI 47198627105; hardening 47198627151; performance benchmark 47198626931.
- PR #88 remains the separate, older Draft line; it was not modified.

Changes added to PR #89 after the previous status snapshot:
- Fabric schema v2 with version-aware, append-only migration, legacy STEEL source canonicalization and preserved historical delivery records.
- Idempotent registration of all 11 owned GitLab projects, retaining numeric project ID and full namespace/path.
- GitLab resource resolver passes the numeric project ID to `/api/v4/projects/:id` endpoints and retains namespace/path for source identity.
- Provider polling now fails closed unless the intelligence-service graph ingestor is present; normalized event persistence/graph ingestion must return OK before the signed STEEL delivery sink is called.
- Regression tests cover fabric migration/restart, duplicate-free project bindings, numeric GitLab IDs, and event-store-only host refusal to ACK.

Classification:
- IMPLEMENTED: fabric v2 migration, 11-project GitLab registry/bindings, GitLab ID resolver, stricter graph-before-ACK wiring.
- TESTED: unit/integration contract suite, hardening suite, app typecheck/build and performance workflow all PASS at the exact head above.
- EXTERNALLY VERIFIED: connected GitHub/GitLab/Netlify account metadata reads described in `PROVIDER-INVENTORY.md`; these are not JACKBOT host reads.
- DEPLOYED: no new JACKBOT deployment; no STEEL receiver deployment or ChatGPT connector deployment.

Still missing for full acceptance:
- Local-server injection of the provider host/intelligence service (the current local server does not wire them).
- JACKBOT-specific GitHub/GitLab/Netlify identity and request-bound runtime credentials.
- Real remote PostgreSQL event/graph/report storage, encryption, backup and retention.
- Full project-level GitLab pipeline-job inventory and complete GitHub workflow/check/security-alert coverage.
- STEEL inbox receiver/inbox migration in the actual app, authenticated information API deployment and MCP JSON-RPC/ChatGPT connector setup.
- Dashboard, scheduled reports, and independently verified end-to-end runtime retrieval.


## Provider-host console injection — verified test contract

- Added optional `jackbotProviderHost` injection to `createLocalServer`.
- The local console uses the injected host's fabric and the same provider-host object for runtime snapshot, run-once, start, stop, listen/open and shutdown/stop.
- Ambiguous simultaneous `jackbotRuntime` and `jackbotProviderHost` injection is rejected.
- Added local HTTP/lifecycle contract tests. This is MOCK_TESTED / CI_TESTED host composition, not EXTERNAL_API_TESTED service operation.
- The default CLI remains local-only and does not instantiate the provider host. Runtime provider credentials, provider identity/evidence verification, request-bound authorization, external persistent stores, STEEL endpoint and authenticated information API remain unconfigured.


## Control-plane hardening — 2026-12-04

The controlled continuation on PR #91 adds two fail-closed corrections:

- Readiness only counts an activation-ready binding when its `connectionId` belongs to a connection whose READ evidence is verified. Orphaned or unverified bindings are explicit blockers.
- `startJackbotHostSafely` attempts `stop()` after open failure, readiness-evaluation failure, a blocked readiness result, and start failure. Cleanup outcome is reported as booleans; exception text and private paths are not exposed.
- The local console's `POST /api/jackbot/runtime/run`, `/start` and `/stop` routes require an injected `authorizeRuntimeControl` callback. Missing, denying or throwing authorizers fail closed with HTTP 403. The callback receives a fixed action, method, path and request headers; it must return literal `true`.
- The callback is a host authorization hook, not provider credentials or a substitute for request-bound provider READ authorization. Provider writes remain disabled.

The corresponding regression suite covers verified parent binding, orphan binding rejection, readiness rollback, open/start/cleanup failures, default-deny runtime controls, accepted operator authorization and redacted authorizer failures.

This is code-level/CI-verifiable hardening. It does not provision a real provider service principal, PostgreSQL, STEEL receiver, public TLS endpoint or ChatGPT MCP connector.


## Provider event classification correction — 2026-12-04

The GitLab pipeline adapter now emits `scm.pipeline.completed` only for an explicit `success` status and `scm.pipeline.failed` only for an explicit `failed` status. Non-terminal and currently unmodelled statuses (including `created`, `pending`, `running`, `manual`, `scheduled`, `canceled` and `skipped`) are not misrepresented as completion events. Dedicated event types can be added later with corresponding fabric-schema and consumer-contract migration.
