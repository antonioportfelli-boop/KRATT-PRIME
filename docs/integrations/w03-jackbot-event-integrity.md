# W03 — JACKBOT durable event journal integrity

**Implementation branch:** feat/w03-jackbot-event-integrity-reconciled-2026-12-08  
**Base:** main at 3101cd6e5dea975f97659955afc4389ee5011c91  
**Scope:** harden the existing jackbot-event-store.mjs over the existing append-only PrimeStore contract. No new database, schema migration, producer transport, provider execution path or authority system is introduced.

## Enforced behavior

- Serialize store opening, append, batch append and list operations within one event-store instance.
- Validate the complete closed event envelope using own enumerable data-property descriptors. Reject symbols, hidden properties, accessors and unknown fields without invoking getters.
- Use the existing stable identity provider + sourceId + eventId and deterministic storage id.
- Treat all normalized event fields other than observedAt and receivedAt as immutable for a replay.
- Return the first persisted event for an identical replay; do not rewrite first-seen receipt timestamps.
- Build the recovered index in a temporary map and publish it only after the entire journal has been validated.
- Validate a storage-level duplicate acknowledgement by reading the actual persisted record and comparing its identity and immutable metadata.
- When a write throws, returns an invalid acknowledgement or cannot be reconciled, clear the in-memory index and set recoveryRequired. A subsequent operation must reconstruct the index from a fully verified journal before continuing.
- Keep bounded page sizes and the existing sequential, non-transactional batch behavior.

## Tests

The focused test suite covers concurrent first writes, conflicting concurrent replay, immutable metadata conflict, restart against the real local PrimeStore journal, lost commit acknowledgement, pre-write failure, missing and valid storage duplicate acknowledgement, malformed property descriptors, tampered historical hash-chain data, pagination and batch behavior.

## Explicit limitations

- The event-store queue serializes one JavaScript instance only.
- PrimeStore remains a local append-only hash-chained journal; it does not provide cross-process distributed locking, remote replication or encryption.
- No distributed exactly-once claim is made. Delivery remains at-least-once with deduplication.
- appendBatch remains sequential and is not an atomic transaction.
- This work does not prove multi-process or PostgreSQL event-store behavior, external provider delivery, independent evidence verification, or the complete governed inference host composition.

## Internal provider-host durable integration evidence

The W03 branch also adds a composition test using the existing `createJackbotPostgresProviderHost` → `createJackbotIntelligenceService` → `createJackbotEventStore` and `createJackbotEcosystemGraph` contracts. The test backs the event, graph and report stores with a shared real local `PrimeStore` journal, executes the provider host with deterministic test adapters, verifies that 12 metadata events are persisted before the 12 signed test ACKs complete, reconstructs the services from a new PrimeStore instance, and confirms all 12 events and graph nodes are recovered.

This is an internal durable integration test. Provider HTTP/authentication and outbox operations remain deterministic fixtures; it does not claim authenticated live GitHub/GitLab connectivity, multi-process PostgreSQL locking for the JACKBOT event journal, or production readiness.

## Compatibility, ownership and rollback

Existing producer evidence or correlation changes under the same event identity may surface as conflicts; reconcile these intentionally rather than weakening the acceptance rule. A single active owner per event journal remains required. W01 owns execution/transport, W02 owns analysis, and W03 owns the interoperability integrity check; this work does not activate W01/W02 transport or supersede their contracts.

Rollback through normal review. No schema change, migration, journal rewrite or destructive action is required. Preserve the journal and investigate any integrity conflict separately. Production rollout requires independent review, existing provider replay compatibility and staging evidence.
