# 30-package implementation matrix

| Package | Status of this slice | Scope |
|---|---|---|
| 01 Sovereign identity | NOT_RUN | No fresh implementation or dedicated acceptance in this slice |
| 02 CERBERUS | BLOCKED | External source/authority/runtime not verified |
| 03 PANDORA | BLOCKED | External source/authority/runtime not verified |
| 04 Signed evidence | CONFIRMED_BY_TEST | Reuses #121 sandbox Ed25519 bundle and adds fenced runtime/CLI; external trust not verified |
| 05 GOLIATH | BLOCKED | External source/authority/runtime not verified |
| 06 Lease and fencing | CONFIRMED_IN_SOURCE | PostgreSQL owner epoch/expiry enforced on journal writes and checked at commit; exact CI in PR |
| 07 Outbox/inbox | NOT_RUN | No fresh implementation or dedicated acceptance in this slice |
| 08 Orphan reconciliation | CONFIRMED_BY_TEST | Retain resource holds across takeover; active resolution still blocked |
| 09 Segmented archive | CONFIRMED_BY_TEST | Read-only bounded-memory archive with pins; live journal remains capped |
| 10 Storage migration | NOT_RUN | No fresh implementation or dedicated acceptance in this slice |
| 11 Typed DAG | CONFIRMED_BY_TEST | Typed .002 DAG for all ten capabilities; no preemption |
| 12 GENESIS bridge | BLOCKED | External source/authority/runtime not verified |
| 13 Execution sandbox | NOT_RUN | No fresh implementation or dedicated acceptance in this slice |
| 14 Solver | NOT_RUN | No fresh implementation or dedicated acceptance in this slice |
| 15 Numeric integrity | NOT_RUN | No fresh implementation or dedicated acceptance in this slice |
| 16 Adapter SDK | NOT_RUN | No fresh implementation or dedicated acceptance in this slice |
| 17 JACKBOT feedback | BLOCKED | External source/authority/runtime not verified |
| 18 PROMETHEUS | BLOCKED | External source/authority/runtime not verified |
| 19 FRAME.9 | BLOCKED | External source/authority/runtime not verified |
| 20 ETHER.NET9 | BLOCKED | External source/authority/runtime not verified |
| 21 Adversarial validation | CONFIRMED_BY_TEST | Focused negative tests, not exhaustive |
| 22 Replay and idempotency | CONFIRMED_BY_TEST | Reuses durable identities across takeover; no new shared protocol |
| 23 Policy lifecycle | NOT_RUN | No fresh implementation or dedicated acceptance in this slice |
| 24 Tenant/secrets | CONFIRMED_IN_SOURCE | Leased runtime audience bound to account; no role/tenant isolation proof |
| 25 Schema evolution | CONFIRMED_BY_TEST | Additive .002; old DAG retained |
| 26 Agent governance | NOT_RUN | No fresh implementation or dedicated acceptance in this slice |
| 27 Cost intelligence | NOT_RUN | No fresh implementation or dedicated acceptance in this slice |
| 28 Observability lab | CONFIRMED_BY_TEST | Pure DAG latency only, not an operational laboratory |
| 29 Self-repair | NOT_RUN | No fresh implementation or dedicated acceptance in this slice |
| 30 Release certification | NOT_RUN | No fresh implementation or dedicated acceptance in this slice |
