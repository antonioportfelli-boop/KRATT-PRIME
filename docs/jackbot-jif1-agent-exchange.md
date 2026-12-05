# JACKBOT JIF/1 — agent exchange (STE-116)

Additive offline, in-process candidate. Trusted host must supply authenticated principals and a synchronous authorization callback. Default DENY. No provider calls, HTTP routes, execution, persistence, external writes, or verified evidence. Review readiness is not authorization. In-memory capacity is intentionally bounded and requires process lifecycle management; restart loses tasks. Journal is internal and not an independently anchored audit log.

Roles: architect proposes; independent auditor and challenger report PASS/FAIL/INSUFFICIENT_EVIDENCE. All reports bind to the same repository and source commit. Blind inboxes, immutable accepted reports, replay checks, expiry, explicit human review.

Run: node --test packages/kratt-orchestrator/test/jackbot-agent-exchange.test.mjs

Remaining gates: existing PrimeStore integration and recovery, verified host identity, TÖEPÄRA evidence adapter, CERBERUS policy integration, bounded provider budget and retries, manual exchange UI, full CI and independent review. No production activation until verified.
