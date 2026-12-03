# JACKBOT — real-time integration observer v1.0

## Purpose

JACKBOT is a bounded, event-driven observer attached to the existing KRATT PRIME orchestrator journal. It provides a single local view of adapter lifecycle, governed reads, authorization/approval outcomes, and local intake/segmentation events without creating a competing registry, policy engine, event store, or execution runtime.

## Runtime contract

- Source of truth: the existing append-only, hash-chained event journal in `packages/kratt-orchestrator/src/orchestrator.mjs`.
- Delivery: in-process synchronous event subscription. Startup can replay events after a sequence cursor; live events are delivered as they are appended.
- Retention: bounded in-memory recent-event metadata ring (default 256 events; configurable maximum 10,000).
- Deduplication: repeated `eventId` values are ignored and counted. Reused/stale sequence numbers with a different event ID are treated as a sequence conflict.
- Gap detection: a forward sequence jump degrades the loop and records the number of missing sequence positions.
- Data minimization: JACKBOT retains only event metadata and digests; it does not retain payload bodies, credentials, tokens, or provider responses.
- Failure isolation: observer callback faults cannot alter the orchestrator's authorization or journal append result.

## Authority and safety boundaries

JACKBOT v1 is `OBSERVE_ONLY`. It does not resolve credentials, load provider adapters, dispatch tasks, run shell commands, mutate external systems, or enable writes. `externalConnections=false` and `externalWrites=false` are part of its health contract. Any future action-capable consumer must use the existing adapter registration, capability, request-bound approval, evidence, idempotency, and durable-receipt paths; it must not bypass them through the observer.

The observer is not a durable event store and does not replace PostgreSQL/Runtime Observatory event persistence. Its ring is process-local and disappears on restart. A sequence gap or malformed envelope is surfaced as `DEGRADED`, not silently treated as complete.

## Local console integration

- `GET /api/jackbot` returns JACKBOT status, counters, and redacted recent event metadata.
- `GET /api/health` includes the JACKBOT runtime status.
- Existing `/api/events`, `/api/state`, and `/api/verify` contracts remain in place.
- The console server remains loopback-only; this change does not add a public listener, provider connection, or production deployment.

## Verification scope

Contract tests cover orchestrator replay/live delivery, payload redaction, duplicate handling, sequence-gap detection, malformed envelopes, bounded retention, lifecycle idempotency, and the local health endpoint. Passing local contract tests does not prove production durability or external integration connectivity.
