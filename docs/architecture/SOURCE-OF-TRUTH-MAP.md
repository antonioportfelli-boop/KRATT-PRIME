# 3XTRINITY / KRATT PRIME — Source-of-Truth Map

**Observed:** 2026-12-08  
**Register schema:** `3xtrinity.source-of-truth-inventory.v1`  
**Permanent canonical repository:** NOT DECLARED

Entries before the [restoration snapshot](#restoration-snapshot-2026-12-15) below are historical. Use the pinned manifest and current snapshot below for present-tense source conclusions.

## Executive finding

The personal and organization KRATT PRIME repositories are separate, actively divergent histories — not mirrors. The current source register intentionally does not promote either repository as the permanent canonical source. The personal repository README describes an engineering workspace containing core/runtime/orchestrator and a separate console; the organization README describes an AURA visualizer with an additive KRATT runtime. Both contain substantive KRATT Core source.

## Repository evidence

| Repository | Observed main SHA | Files | Current role | Classification |
|---|---|---:|---|---|
| [Personal KRATT-PRIME](https://github.com/antonioportfelli-boop/KRATT-PRIME) | `e0116b1eefc37df2c13f9b906e58c0b383eb5893` | 383 | Engineering workspace candidate with core/runtime/orchestrator and local console | UNVERIFIED |
| [Organization KRATT-PRIME](https://github.com/3XTRINITY-CORPORATION-AND-SOFTWARE/KRATT-PRIME) | `e0f1510e4aec2c2437404b7c88030a189fb5a340` | 342 | AURA visualizer product shell with additive KRATT runtime | PRODUCT_SHELL |

## Exact file comparison

The recursive Git trees were inspected at the exact main heads above. There were **178 common relative paths**: **120 identical blobs** and **58 different blobs**. The personal repository has **205 personal-only paths**; the organization repository has **164 organization-only paths**.

Important divergences include:

- `packages/kratt-core/src/prime-store.mjs`
- `packages/kratt-core/src/outbox-worker.mjs`
- `packages/kratt-core/src/postgres-outbox-store.mjs`
- `packages/kratt-core/src/policy.mjs`
- `packages/kratt-core/src/contracts.mjs`

These are material persistence, worker, authorization and contract boundaries. Do not copy one side over the other or merge historical branches without a reviewed component-level reconciliation.

Identical blob examples include `evidence-ledger.mjs`, `policy-router.mjs`, `memory-ledger.mjs` and `adapter-registry.mjs`; identical content at two locations does not itself establish shared ownership or a release boundary.

## Product and module boundaries

| Component | Classification | Finding |
|---|---|---|
| Personal `packages/kratt-core/` overlapping with organization core | DUPLICATE_CANDIDATE | Several critical same-path files have diverged blobs |
| Personal `packages/kratt-orchestrator/` | UNVERIFIED | Present in personal workspace; composition and ownership to be reconciled |
| Personal `products/kratt-prime-console/` | PRODUCT_SHELL | Local-first Signal-to-Evidence console |
| Personal AURA root shell | PRODUCT_SHELL | Separate visual product; not KRATT Console |
| Organization `programs/web/` | PRODUCT_SHELL | AURA PWA / visualizer boundary |
| Organization `packages/kratt-core/src/integrations/steel/mapper.mjs` | ADAPTER | Organization-specific STEEL mapper |
| Personal `packages/goliath-kernel/` | EXPERIMENTAL | Kernel specimen; not proof of independent GOLIATH OS integration |

The machine-readable inventory retains every path and blob SHA from both recursive trees, plus the classification notes and service register.

## Connected platform evidence

| System | Observed state | Important limitation |
|---|---|---|
| GitHub personal | READ_VERIFIED; isolated branch write and Draft PR verified | Main not modified by the #112 repair; #110 and #111 already merged |
| GitHub organization | READ_VERIFIED | Separate history; no canonical promotion |
| GitLab `ARHIDEKT/my-side-project` | READ_VERIFIED; main pipeline #448 passed with warnings | MR !51 and !47 have failed head pipelines |
| Lovable Runtime Observatory | READ_VERIFIED | GET-only client; database disabled; unpublished; agent needs attention/out of credits |
| Base44 Integration Hub | ERROR | Build status error; 24 entity schemas inspected; RLS needs security review |
| Netlify `kratt-fabric` | READ_VERIFIED | Current production-context deploy is API upload with null commit/branch provenance |
| Asana | AUTHENTICATED | 85 tasks; 70 incomplete; P0 work remains open |
| Linear | AUTHENTICATED | Project remains Planned; STE-106 moved In Progress for active event-ledger work |
| Slack | READ_VERIFIED | Retrieved historical decisions; no matching JACKBOT W03 thread in search result |
| Figma | AUTHENTICATED | Weave not linked; no project design file key/node supplied |

## Governed OpenAI host — implementation versus integration

The personal mainline now contains `packages/kratt-orchestrator/src/host/openai-inference-postgres.mjs`. It defaults to disabled and requires thirteen injected authority callbacks before enabling. The current PostgreSQL integration tests use deterministic authority fixtures and an ephemeral database. The host adapter is real code, but the injected callbacks are not proof of live CERBERUS, PANDORA or TÖEPÄRA bindings. Keep inference disabled until actual policy/approval, cost reservation, credential resolution, independent evidence verification and event-store implementations are composed and contract-tested.

## PR lineage and W03 evidence

- PR #100 is now merged (2026-12-08); this is a refreshed state, not the previous open snapshot.
- PR #98 remains open Draft and stale; its patch was reconciled onto a fresh branch rather than merged.
- PR #101 remains an open documentation Draft.
- PR #110 merged with final HEAD `5907c3e93b708a48a66f48c5d99715a10fa16fe3`; exact-head successful CI runs: 47982804127, 47982804101, 47982804218, 47982804072. Earlier runs are historical evidence, not final-head evidence.
- PR #111 merged with final HEAD `e291a71e926e9220f2beba10e330ef4d79821312`; exact-head successful CI runs: 47982220572, 47982220614, 47982220785, 47982220726.

## Promotion order

1. Keep current personal and organization histories untouched; do not mirror either.
2. Independently review the merged W03 #110 implementation and validate post-merge recovery at the pinned main.
3. Reconcile the five critical divergent Core modules with contract-level tests and explicit owners.
4. Compare orchestrator/runtime ownership and migration sequences before selecting a canonical boundary.
5. Publish a signed/approved architecture decision record naming the canonical engine source and any product-shell repositories.
6. Only after that decision, build cross-repo adapters and a reviewed migration plan.

## Status semantics

- **BUILD COMPLETE** means code and required local/exact-head tests exist and pass for the bounded slice.
- **INTEGRATION VERIFIED** requires authenticated cross-system behaviour plus durable evidence.
- **RELEASE READY** requires independent review, source provenance, security gates and explicit release approval.

The ecosystem is not currently INTEGRATION VERIFIED or RELEASE READY.


## Post-merge refresh

PR #110 merged at `d5d6a6a2498f66b6d447c47c33d76e7096c6c6db`; PR #111 merged at `e0116b1eefc37df2c13f9b906e58c0b383eb5893`, now current personal main. The full recursive tree comparison was rerun: personal main has 383 files, organization main 342; 178 common paths include 120 identical and 58 divergent blobs. Main push CI #48061758894 passed typecheck/build. No permanent canonical repository is declared.


## WP-01 executable verification

Run on Node.js 22 from this engineering workspace:

```sh
node scripts/verify-source-inventory.mjs --live
```

For private repositories, supply a read-only GitHub token via the existing `GITHUB_TOKEN` environment variable with access to Contents, Pull requests and Actions in both named repositories as needed. Do not paste credentials into commands or evidence reports. No credential is created by the verifier.

The CLI is explicitly opt-in. The adapter uses only fixed-origin GitHub GET endpoints, rejects redirects, bounds each request to 15 seconds, and denies missing or truncated trees, incorrect paths/blob hashes, mismatched merge receipts, wrong CI events/HEADs, incomplete runs and unauthorized canonical promotion. It compares the two pinned **main snapshots**, not the current branch tips or the verifier's own commit, and verifies the two merged PR receipts and their nine recorded CI runs (including main push CI).

Output is a JSON receipt with an inventory SHA-256 digest, verified tree references, run IDs and a scoped verdict. Exit 0 means pinned evidence matched; exit 1 means DENY; exit 2 means invalid invocation. The digest is not a signature. Neither verdict authorizes merge, release, provider activation or canonical promotion. Local automated tests use deterministic API fixtures; a real authenticated invocation is separately required to establish live source evidence. No automatic external API calls are added to the regular test suite.

## Restoration snapshot (2026-12-15)

| Repository | GitHub project ID | Pinned main |
|---|---:|---|
| [Personal KRATT PRIME](https://github.com/antonioportfelli-boop/KRATT-PRIME/tree/cc72f6bb15b344742be95cc38c0b90ea561294d7) | 1440426380 | `cc72f6bb15b344742be95cc38c0b90ea561294d7` |
| [Organization KRATT PRIME](https://github.com/3XTRINITY-CORPORATION-AND-SOFTWARE/KRATT-PRIME/tree/e0f1510e4aec2c2437404b7c88030a189fb5a340) | 1440326022 | `e0f1510e4aec2c2437404b7c88030a189fb5a340` |

The [exact GitHub ancestry comparison](https://github.com/3XTRINITY-CORPORATION-AND-SOFTWARE/KRATT-PRIME/compare/e0f1510e4aec2c2437404b7c88030a189fb5a340...antonioportfelli-boop:cc72f6bb15b344742be95cc38c0b90ea561294d7) reports **397 personal-only and 377 organization-only commits** since common ancestor `ef3422809bbc54381a9ca3a15904727074ca0b16`. These figures measure history, not uniqueness of functionality. The checked manifest partitions source blobs at the same pins; the personal inventory carries forward unmodified paths from its historical pinned manifest and refreshes all 145 changed paths using the exact compare and exact-head blob reads. A direct GitHub recursive-tree check matched all 512 personal and 342 organization blobs with zero mismatches. The [restoration manifest](../../reports/source-of-truth-inventory-restoration.json) is separate from the historical manifest consumed by Evidence Continuum. Verify the restoration manifest with `node scripts/verify-source-inventory.mjs --live --restoration`; legacy `--live` continues to check the unchanged historical manifest. The same verifier checks full tree coverage and binds ancestry and GitHub project identities for the restoration manifest.

[Personal main CI run 49429846757, job 152151806195](https://github.com/antonioportfelli-boop/KRATT-PRIME/actions/runs/49429846757/job/152151806195) succeeded, including Node 22 install, contract tests, typecheck and build. The organization commit has historical CI failures; no cross-repository compatibility test is inferred. The principal source-map/verifier work in [merged #112](https://github.com/antonioportfelli-boop/KRATT-PRIME/pull/112) supersedes the stale inventory in [#103](https://github.com/antonioportfelli-boop/KRATT-PRIME/pull/103); do not merge the old map on top of this one.

Scoped GitLab search did not resolve any corresponding KRATT PRIME source mirror. That does not exclude private or differently named projects. No permanent canonical engine repository is declared; no external TÖEPÄRA authority or deployment provenance was demonstrated. An inventory verification receipt is local, read-only evidence, not a release approval.
