# KRATT PRIME — Repository Divergence Report

**Observed:** 2026-12-08  
**Personal main:** `e0116b1eefc37df2c13f9b906e58c0b383eb5893`  
**Organization main:** `e0f1510e4aec2c2437404b7c88030a189fb5a340`

## Comparison methodology

Compared every blob path from each repository's recursive Git tree at the exact heads above. The trees were not truncated.

| Metric | Result |
|---|---:|
| Personal repository files | 383 |
| Organization repository files | 342 |
| Shared relative paths | 178 |
| Shared paths with identical blob SHA | 120 |
| Shared paths with different blob SHA | 58 |
| Personal-only paths | 205 |
| Organization-only paths | 164 |

## Highest-risk divergent files

| Path | Classification | Reason |
|---|---|---|
| `packages/kratt-core/src/prime-store.mjs` | DUPLICATE_CANDIDATE | Journal format, serialization, recovery, locking and integrity semantics may differ |
| `packages/kratt-core/src/outbox-worker.mjs` | DUPLICATE_CANDIDATE | Worker concurrency, lease, cancellation and retry semantics may differ |
| `packages/kratt-core/src/postgres-outbox-store.mjs` | DUPLICATE_CANDIDATE | PostgreSQL fencing and schema compatibility require review |
| `packages/kratt-core/src/policy.mjs` | DUPLICATE_CANDIDATE | Authorization and request-bound approval semantics may differ |
| `packages/kratt-core/src/contracts.mjs` | DUPLICATE_CANDIDATE | API/event contract versions may differ |

## Identical blobs — not automatic canonical ownership

The following core files are byte-identical at the observed heads:

- `packages/kratt-core/src/evidence-ledger.mjs`
- `packages/kratt-core/src/policy-router.mjs`
- `packages/kratt-core/src/memory-ledger.mjs`
- `packages/kratt-core/src/adapter-registry.mjs`

Identical content does not mean the repositories share branch history or release ownership. Treat these as potential shared contracts; maintain two copies until a separately reviewed ownership and extraction decision exists.

## Asymmetric modules

The personal repository contains implementation paths not present at the same path in the organization repo, including:

- `packages/kratt-orchestrator/`
- `packages/kratt-core/src/authorized-dispatch.mjs`
- `packages/kratt-core/src/approval-evidence.mjs`
- `packages/kratt-core/src/evidence-integrity.mjs`

The organization repository contains modules absent at the same paths in the personal repo, including:

- `packages/kratt-core/src/word-semantic-model.mjs`
- `packages/kratt-core/src/postgres-semantic-memory-store.mjs`
- `packages/kratt-core/src/postgres-runtime-observatory-store.mjs`
- `packages/kratt-core/src/semantic-policy-authorizer.mjs`
- `packages/kratt-core/src/integrations/steel/mapper.mjs`

These are path-level differences, not necessarily proof that no conceptual equivalent exists elsewhere. The exact full inventory is in `reports/source-of-truth-inventory.json`.

## Decision

**No canonical repository is selected.** Do not merge, mirror, rebase or overwrite either history blindly. The next promotion decision requires independent review of critical module diffs, migration compatibility, ownership, tests and release provenance.


## Post-merge refresh

PR #110 merged at `d5d6a6a2498f66b6d447c47c33d76e7096c6c6db`; PR #111 merged at `e0116b1eefc37df2c13f9b906e58c0b383eb5893`, now current personal main. Full recursive trees were re-read: personal 383 files, organization 342; 178 shared paths, 120 identical and 58 divergent blobs. Main push CI #48061758894 passed typecheck/build. No canonical repository promotion was made.
