# WP-02–06 — Source evidence convergence

Build on merged WP-01, not a second GitHub reader or alternative canonical authority.

| WP | Component | Scope |
|---|---|---|
| 02 | source-evidence-graph | Deterministic typed provenance graph from the pinned inventory |
| 03 | source-evidence-impact | Structural/digest/reconstruction verification and reverse reachability |
| 04 | source-evidence-admission | Calls existing WP-01 live verifier inside a read-only gate |
| 05 | source-evidence-fabric | Existing Fabric and evidence-ledger contract projections |
| 06 | source-evidence-convergence | Composed pipeline, CLI and diagnostic envelope |

Each repository/path occurrence has five relations: snapshot contains occurrence, occurrence has path, occurrence references blob, snapshot requires check, check targets occurrence. 725 recorded occurrences yield 3,625 unique typed edges; shared path and blob nodes permit real provenance reachability across repositories. These are not static imports, runtime dependency declarations, or 3,625 separate executable statements. Counts are derived and checked, not stored as fabricated edges.

Run explicitly on Node 22:

    node scripts/source-evidence-convergence.mjs --live
    node scripts/source-evidence-convergence.mjs --live --path packages/kratt-core/src/prime-store.mjs

The existing GITHUB_TOKEN environment variable may be supplied by a trusted operator for read-only access. No external API calls in default tests. The CLI outputs graph, impact (optional), admission, evidence receipt, validated Fabric and ledger events, and diagnostic summary. Exit 0 means pinned evidence verified for read-only use; 1 DENY; 2 usage error.

The graph contains declared claims until WP-01 independently validates the pinned commits. Hashes detect corruption; they do not prove a signer or authenticate the host. A trusted host controls the reader. A positive receipt is not a CERBERUS policy decision, a release approval, or permission to execute a task. No live event delivery, persistence, distributed transaction, external JACKBOT/TÖEPÄRA/CERBERUS/GOLIATH/FRAME.9 integration, current-head freshness check or canonical promotion is implied. Historical PR #110/#111 receipts and original pinned trees remain the scope of WP-01. Use a separately reviewed refresh before representing later main tips. Impact is provenance reachability, not source-level call graph or import dependency analysis.

The existing JACKBOT durable graph has a different schema and persistence model; this adapter deliberately produces a bounded read-only graph rather than altering the durable store or pretending to persist thousands of relations.
