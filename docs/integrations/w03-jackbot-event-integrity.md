# W03 — JACKBOT event journal integrity

Baseline: KRATT-PRIME main f7177fa0ccffa0da7dbb66ad8da9c2b4ccecc146 (PR #98 ported from 408bdc31).
Scope: existing jackbot-event-store.mjs and its tests; no new storage engine or schema migration.

## Behavior
- Serialize initialization, reads and appends within a single event-store instance.
- Require exact enumerable own data properties for the closed event envelope.
- Event identity remains provider + sourceId + eventId. All normalized fields except observedAt and receivedAt are immutable on replay. A changed correlation, classification, source/evidence reference, repository or occurrence time is a conflict, not a successful duplicate.
- Return the first persisted event on an identical replay; delivery observation times are not silently rewritten.
- Restore into a temporary index; publish it only after every event is validated and its derived ID matches the persisted storage ID.
- A storage-level duplicate must resolve to the actual persisted event; a missing/conflicting record fails closed.
- A failed or uncertain write closes and clears the index, requiring verified recovery before the next operation. The durable journal is not deleted. A changed PrimeStore anchor remains closed; establish exclusive ownership and inspect or reopen with a fresh store instead of automatically re-anchoring the same instance.

## Scope and limitations
Single active owner per event journal remains required. This is not distributed locking, cross-tenant authentication, policy admission, exactly-once external delivery or independent evidence verification. Multiple processes and stores must obey their own writer/lease rules. Existing producer evidence or correlation changes under the same identity may now surface as conflicts; reconcile intentionally rather than changing the acceptance rule. Observed/received timestamps on a replay are ignored in favor of the first receipt. Existing batch semantics remain sequential, not transactional. Offset pagination remains unchanged.

## Verification
Run `node --test packages/kratt-orchestrator/test/jackbot-event-store.test.mjs` and `npm run kratt:test`. Includes actual temporary PrimeStore journal, concurrent first writes, restart, strict envelope validation, storage duplicate verification, uncertain write recovery and conflicting historical records. No live providers, production writes or secret material.

## Rollback
Revert this PR through normal review. No schema change, migration, journal rewrite or destructive action. Preserve journal and investigate any integrity conflict separately. A production rollout requires independent review, existing provider replay compatibility and staging evidence.

W01 owns execution/transport; W02 owns analysis; W03 owns the interoperability integrity check. This does not activate W01/W02 transport or supersede their contracts.
