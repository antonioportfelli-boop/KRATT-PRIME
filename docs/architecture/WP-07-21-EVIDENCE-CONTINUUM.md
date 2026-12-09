# WP-07–21 — Evidence Continuum v2

This is a bounded first implementation of the fifteen work packages, not the full 4,500 LOC/module mandate. Reuse WP-01 through WP-06 and the existing PrimeStore rather than creating another trust root.

| WP | Module | Responsibility |
|---|---|---|
| 07 | contracts | bounded JSON data, descriptors, SHA and schema helpers |
| 08 | gateway | request budget and concurrency over existing GET reader |
| 09 | tree | exact commit/tree and mode/path/duplicate checks |
| 10 | merge | merged PR and exact-head Actions run verification |
| 11 | refresh | reconstruct candidate inventory from explicit pins |
| 12 | delta | repository/path/blob changes |
| 13 | revalidation | deterministic recommended gate priority |
| 14 | bundle | bind graph, verification, receipt and projections |
| 15 | archive | serialized PrimeStore journal and readback |
| 16 | replay | verify records, rebuild index |
| 17 | query | bounded listing and exact digest lookup |
| 18 | outbox | pull queue and explicit local acknowledgements |
| 19 | audit | local chain/integrity verdict, not source reattestation |
| 20 | diagnostics | bounded status, counts, request budget and blockers |
| 21 | runtime | refresh, delta, plan, verify, archive, audit, outbox |

## Operator commands (Node 22)

Use a dedicated local journal outside the repository. Do not commit it: it can contain private source metadata. Restrict filesystem access. A read-only GitHub credential may be supplied through the existing GITHUB_TOKEN variable; never embed credentials in files.

    node scripts/evidence-continuum.mjs refresh /private/path/evidence.jsonl reports/continuum-refresh-plan-2026-12-09.json
    node scripts/evidence-continuum.mjs audit /private/path/evidence.jsonl
    node scripts/evidence-continuum.mjs list /private/path/evidence.jsonl
    node scripts/evidence-continuum.mjs pending /private/path/evidence.jsonl

ack-local accepts journal path, bundle digest, event ID and receipt digest. It records a local consumer acknowledgement only. It is not a remote delivery receipt.

The plan pins the observed post-#114 personal main, organization main, main push CI and exact-head CI for #110, #111, #112, #114. Refresh verifies the pinned snapshots, not current tip freshness. Other service, work-item and component metadata remains historical baseline context. The original inventory is preserved for existing reproducible tests.

The runtime checks the journal before reading, then constructs a candidate, runs WP-01–06, persists the bundle and checks replay. An ambiguous write poisons that archive instance; reopen and verify rather than retrying blindly. The dedicated journal is bounded to 256 entries, single writer, local only. PrimeStore is not an encrypted, distributed, signed or externally anchored ledger. Local audit is consistency, not proof against a privileged writer replacing the entire journal. External transport, actual CERBERUS approval, FRAME.9 host integration, and canonical promotion remain NOT_CONNECTED. No deployment or production authorization.

## Full directive acceptance (remaining work)

Each module target: at least 4,500 meaningful source lines only where justified by functional requirements; no generated padding. Expand with explicit contracts, failure/recovery tests, authenticated staging integration, resource budgets, threat model, migration/replay compatibility, observability and independent review. Separate releases, no main writes without approval. Verify exact-head CI and measure actual diff rather than counting planned lines.
