# JACKBOT JIF/1 — agent exchange (STE-116)

Additive offline, in-process candidate. Trusted host must supply authenticated principals and a synchronous authorization callback. Default DENY. No provider calls, HTTP routes, execution, persistence, external writes, or verified evidence. Review readiness is not authorization. In-memory capacity is intentionally bounded and requires process lifecycle management; restart loses tasks. Journal is internal and not an independently anchored audit log.

Roles: architect proposes; independent auditor and challenger report PASS/FAIL/INSUFFICIENT_EVIDENCE. All reports bind to the same repository and source commit. Blind inboxes, immutable accepted reports, replay checks, expiry, explicit human review.

Run: node --test packages/kratt-orchestrator/test/jackbot-agent-exchange.test.mjs

Remaining gates: existing PrimeStore integration and recovery, verified host identity, TÖEPÄRA evidence adapter, CERBERUS policy integration, bounded provider budget and retries, manual exchange UI, full CI and independent review. No production activation until verified.

## JIF/1.1 durable candidate

`createDurableAgentExchange({store, authorize, now, maxTasks})` wraps the in-process exchange using a dedicated PrimeStore journal. Its asynchronous API serializes calls within one instance, reconstructs from verified entries and acknowledges mutations only after a confirmed store write. Historical replay does not grant current authorization; every new operation still goes through the host policy callback. The journal contains plaintext objectives and reports, so use a private local path, never credentials or sensitive payloads. One active wrapper per journal is required; multiple instances sharing a store, distributed claims, trusted time, retention, external hash anchoring, key management and production recovery are not implemented. Capacity is finite (at most four events per task); do not automatically delete journal history. No HTTP/provider integration or automatic import of manual claims. Manual role contract: architect PROPOSE; auditor/challenger PASS with evidence refs, FAIL or INSUFFICIENT_EVIDENCE; negative verdict requires review; readiness is not approval. A verified host must separately establish identities, source and evidence. Run `node --test packages/kratt-orchestrator/test/jackbot-durable-agent-exchange.test.mjs`.
