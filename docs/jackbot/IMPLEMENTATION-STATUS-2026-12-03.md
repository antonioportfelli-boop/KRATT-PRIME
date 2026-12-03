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
