# KRATT PRIME System Architecture
Status: TARGET ARCHITECTURE — not a claim of completed implementation  
Version: 3.0

## Logical layers
1. Control plane — task admission, orchestration, policy decisions and operator controls.
2. Policy and authorization — trusted context, identity, scope intersection, approval verification and kill switch.
3. Agent runtime — registry, scheduling, leases, lifecycle, budgets and cancellation.
4. Typed memory — durable facts/events, provenance, retention, conflict handling and retrieval.
5. Evidence and audit — source verification, immutable event history, decision records and integrity proofs.
6. Adapter gateway — GitHub, GitLab, Telegram, local APIs and external AI providers.
7. Presentation/platforms — AURA, STEEL, CERBERUS, FRAME.9 and Trinity Edge interfaces.

## Trust boundaries
- User/request payloads and agent outputs are untrusted until validated.
- Adapter responses are untrusted until authenticated and schema-validated.
- Only the server-owned composition root may inject trusted clocks, key registries, evidence verifiers and durable nonce stores.
- No client or agent may self-assign capabilities or elevate scope.

## Request lifecycle
1. Authenticate caller and resolve principal.
2. Validate canonical task envelope and idempotency key.
3. Load trusted context and effective policy.
4. Intersect principal, parent, child, connector, task and resource scopes.
5. Verify evidence provenance and freshness.
6. Verify request-bound approval when required.
7. Evaluate cancellation and global kill switch.
8. Persist decision and execution intent transactionally.
9. Dispatch through narrowly scoped adapter.
10. Persist outcome and audit event idempotently.
11. Return result with evidence references and explicit status.

## Module contracts
Core policy remains side-effect free where practical. Persistence interfaces document transaction and consistency guarantees. Adapters cannot bypass policy or create authority. UI surfaces display state but do not establish trust. Cross-module schemas are versioned and compatibility-tested.

## Deployment profiles
- Local single-host: SQLite may be acceptable for durable nonce/event state with tested backups and transaction semantics.
- Multi-host: use shared transactional storage and fencing/lease semantics; local SQLite does not provide distributed consistency.
- Offline/local-first: queue only permitted operations; revalidate authorization and freshness before replay.
- Production: disabled until key custody, observability, backup/restore, incident response and acceptance gates are approved.

## Verified implementation snapshot — 2026-11-29

This is an implementation snapshot, not a replacement for the target architecture above.

- The canonical development repository inspected was antonioportfelli-boop/KRATT-PRIME. The verified main baseline was 2bb65273b3fd8603fc13fb7e3795a02548c53a46; the isolated repair branch was 4237e5e3bb71c018338b8e6caaaad7ede1933bc7.
- The root application is a Vite/TypeScript SPA. The separate KRATT PRIME Console is explicitly a local development preview with synthetic records; it does not connect to remote providers or execute external writes.
- Core components include the policy engine, trusted authorization runtime composition root, agent registry, generic adapter-contract validator, STEEL factory-protocol adapter, Fabric event-envelope validator, semantic-integrity pipeline and PostgreSQL outbox/snapshot-store modules.
- The Fabric event module validates and freezes an envelope; it does not authenticate the producer, authorize side effects or persist the event. Those duties remain separate contracts.
- The agent registry inspected is process-memory based. It is not evidence of a durable distributed agent registry.
- Wave 8 contains a staging-only Telegram/OpenAI ingestion path. OpenAI text processing requires explicit consent configuration; webhook writes and staging migrations have separate opt-in controls. This is not a normalized multi-provider runtime for OpenAI and xAI/Grok.
- STEEL interoperability uses the existing factory protocol adapter. The adapter test suite passed in the verified 367-test run. Cross-system cancellation, transport correlation and independently verified evidence mapping still require further integration work.
- Runtime observability and Forge Control Desk are not accepted as production-ready solely from their documents or local console preview.

Verified CI evidence for the repair branch is recorded in reports/CI-EVIDENCE.md. The current green result does not authorize merging or deployment.
