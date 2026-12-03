# 3XTRINITY SOFTWARE — canonical source registry

**Snapshot date:** 2026-12-03  
**Evidence type:** GitHub/GitLab repository metadata, branch heads, ancestry comparison, recursive trees, PR/MR state and visible pipeline status  
**Decision status:** product sources mapped; KRATT PRIME canonical repository owner decision remains open

## 1. Registry rules

- Repository identity, product identity, deployment identity and runtime identity are separate concepts.
- A personal fork is not silently promoted over its parent; a parent repository is not silently promoted over a fork.
- A module path inside a monorepo is not an independent repository.
- A UI route, catalog record, mock, passing unit test or historical pipeline is not proof of a live connection.
- An unverified fact is marked NOT_VERIFIED or PENDING_REFRESH; previous observations are not presented as current.
- This registry is descriptive. It cannot authenticate providers, grant capabilities, deploy software or enable external writes.

## 2. KRATT PRIME source-of-truth decision

| Field | Personal repository | Organization repository |
|---|---|---|
| Repository | antonioportfelli-boop/KRATT-PRIME | 3XTRINITY-CORPORATION-AND-SOFTWARE/KRATT-PRIME |
| Relationship | Fork of organization repository | Parent organization repository |
| Default branch | main | main |
| Observed HEAD | 8d49c5c3bc79bb3c77539c15430aa0ec565c5006 | e0f1510e4aec2c2437404b7c88030a189fb5a340 |
| Interim role | Governance/integration development candidate | Broad runtime/platform implementation candidate |
| Canonical decision | OWNER_DECISION_REQUIRED | OWNER_DECISION_REQUIRED |

The exact cross-fork compare returned:
- Personal: 152 commits ahead and 377 commits behind.
- Common ancestor: ef3422809bbc54381a9ca3a15904727074ca0b16.
- Recursive trees: personal 274 files; organization 342 files.
- Shared paths 156; 112 identical, 44 divergent.
- Personal-only 118; organization-only 186.

These are two distinct histories with unique implementation on both sides. Do not merge the full trees, reset a branch, or blindly cherry-pick. Reconcile by module and reviewed contract.

## 3. Repository inventory

| Product / system | Repository | Branch and HEAD | Source relationship | Readiness / note |
|---|---|---|---|---|
| KRATT PRIME (personal) | antonioportfelli-boop/KRATT-PRIME | main — 8d49c5c3bc79bb3c77539c15430aa0ec565c5006 | Personal fork | Integration candidate; not sole canonical |
| KRATT PRIME (organization) | 3XTRINITY-CORPORATION-AND-SOFTWARE/KRATT-PRIME | main — e0f1510e4aec2c2437404b7c88030a189fb5a340 | Fork parent / separate org history | Runtime candidate; not sole canonical |
| KRATT FABRIC / My Side Project | ARHIDEKT/my-side-project | main — 48c1e41c1a84bdf5e4d575afc63e75fa7182eab8 | Customer application on GitLab | Protected main; MR !49 Draft |
| GOLIATH OS | goliath-os1/goliath-os | main — 636062af523c4c27ba0c747b77b822c2163c1844 | Independent private GitLab repo | Product repository; no live privileged host link verified |
| STEEL | 3XTRINITY-CORPORATION-AND-SOFTWARE/STEEL-3XTRINITY-CORPORATION-OFFICIAL-APP- | main — 12fe999789fe7c415baa6a09139a95d8e3f4acc7 | Organization GitHub repo | PR #90 merged |
| FRAME.9 | antonioportfelli-boop/FRAME.9 | main — 4fca91b73abdebf0c882266cd4877df4563b471c | Personal GitHub repo | PR #71 Draft; Forge.-9 remains development line |
| AURA | 3XTRINITY-CORPORATION-AND-SOFTWARE/AURA-3XTRINITY-CORPORATION-SOFTWARE-OFFICIAL-visualizer-programm | main — 22caaeac17bf157cc6354d570f574bff2731e644 | Independent organization repo | Visualizer product; source relation to embedded AURA copies unverified |

## 4. Product and module ownership map

| Product / module | Verified source path | Repository owner | Classification |
|---|---|---|---|
| KRATT PRIME core | packages/kratt-core | Personal and organization KRATT trees, with divergent histories | Central authorization/orchestration authority |
| KRATT PRIME runtime | packages/kratt-runtime | KRATT PRIME; exact parity across the two histories must be checked by path | Runtime component |
| KRATT PRIME Console | products/kratt-prime-console | Personal KRATT PRIME | Separate local-first UI; sample data is DEMO |
| KRATT FABRIC | src/lib/kratt, src/lib/kratt-status.functions.ts | ARHIDEKT/my-side-project | Customer-facing control plane |
| FRAME.9 | Separate repository plus src/routes/_authenticated/frame9.tsx UI route | Personal FRAME.9 repo; My Side Project contains customer UI only | Runtime product and a separate portal surface |
| GOLIATH OS | Separate goliath-os1/goliath-os repository | GOLIATH OS GitLab group | Host/operational intelligence product |
| GOLIATH kernel specimen | packages/goliath-kernel | Personal KRATT PRIME repository | Experimental component, not GOLIATH OS |
| STEEL | STEEL repository root and studio modules | STEEL organization repository | Music production/audio product |
| CERBERUS | cerberus/core/decide.ts and related policy/receipt modules | STEEL repository | Trust/decision subsystem; not a competing central authorization authority |
| AURA official | AURA repository src/ | AURA organization repository | Separate visualizer product |
| AURA embedded shell | src/App.tsx and trinitywayve-aura/ | Personal KRATT PRIME repository | Embedded copies; canonical copy relationship unverified |
| PANDORA | src/routes/pandora.tsx and drizzle/migrations/0010_pandora_ledger.sql | My Side Project | Finance sandbox module |
| TRINITY EDGE / EdgeFlow | src/lib/platform/edgeflow-engine.ts and EdgeFlow UI | My Side Project | Edge module source; live hardware link unverified |
| MÕTLEMINE | packages/kratt-core/src/motlemine-engine.mjs | Personal KRATT PRIME tree | Reasoning component; evaluation completeness not established |
| SIPA-11 | packages/kratt-core/src/semantic-integrity.mjs | Personal KRATT PRIME tree | Semantic integrity component |
| SMF-01 | packages/kratt-core/src/semantic-morphosis.mjs | Personal KRATT PRIME tree | Semantic transformation component |
| CHIRO-X | packages/kratt-core/src/chiro-x.mjs | Organization KRATT tree | Multimodal interpretation component |
| ARTHAUSE | packages/kratt-core/src/arthause-pipeline.mjs | Organization KRATT tree | Hardware-aware output pipeline; execution remains restricted |
| NNN | No verified canonical path/repository found | UNASSIGNED | NOT_VERIFIED; do not claim implemented |

## 5. PR/MR and CI evidence snapshot

| Workstream | Current review state | Exact observed evidence |
|---|---|---|
| KRATT PR #73 | Merged | Merge commit 4ea54c52474d9e82647ed328cb6e176cf393f48e |
| KRATT PR #74 | Merged | Merge commit 8d49c5c3bc79bb3c77539c15430aa0ec565c5006 |
| KRATT PR #75 | Merged | Merge commit e8c0f18f1262bc398bd09c619e6c4df8283e77fd |
| KRATT PR #76 | Merged | Merge commit c69c6c570c43277f4ab78ad7d33be80006056a6e |
| KRATT PR #77 | Merged | Merge commit e94ae86af8a65391fdea6df1fee29f2326f55a47 |
| KRATT PR #78 | OPEN / DRAFT | Head 43179c238d8d37149b2ceba6b69d939bda11e63d; four latest-head workflows succeeded; real host/PG integration blockers remain |
| KRATT PR #79 | OPEN / DRAFT | Head e8f4719ed44b3e56a644a06dafbfe65dd79deb6e; five latest-head workflows succeeded; source registry and AURA/KRATT identity repair awaits review |
| KRATT PR #80 | OPEN / DRAFT | Head cb5174a724e041019ee4875a7040c3dd0c7da6cb; four latest-head workflows succeeded; dependency lockfile proposal is not yet promoted into the committed lockfile |
| My Side Project MR !50 | OPEN / DRAFT | Branch feature/wave8-p0-credential-hygiene-2026-12-03 at a65bdd1f91a418faa12abdb3e0affe848997a117; documentation-only credential hygiene record; pipeline status NOT_VERIFIED (read returned 403) |
| My Side Project MR !49 | OPEN / DRAFT | Head 9bd06084de904d52ab7254e6e1f242e22d1e6447; pipeline #3145371020 success; six blocking jobs succeeded, formatting report is non-blocking warning |
| FRAME.9 PR #71 | OPEN / DRAFT | Head 8339dee8c6c0c3d1ce0d6dffadeb1e08250a1134; two visible workflows succeeded |
| STEEL PR #90 | Merged | Merge commit and current main 12fe999789fe7c415baa6a09139a95d8e3f4acc7 |
| GOLIATH OS | No open MRs found in inspected list | Main pipeline #2891322860 and bridge pipeline #3042447590 succeeded on observed historical SHAs |

A passing workflow on a feature branch does not merge the work and does not prove live provider authentication.

## 6. Runtime and connector readiness

- KRATT Wave 7 remote-MCP adapter entries remain blocked because GitLab/TinyFish Streamable HTTP uses POST while the current external-network policy allows GET only.
- Fixed HTTPS GET provider adapters are source-implemented but require server-owned principal, tenant, credential, policy, rate-limit, outbox-lease and evidence composition.
- No ChatGPT connector read counts as a KRATT-host authenticated live probe.
- No provider is marked VERIFIED_READ_ONLY unless the KRATT runtime executes the read and persists evidence/result with a verifiable audit receipt.
- Supabase RLS and cross-tenant isolation remain unverified.
- Real PostgreSQL 16 integration is not yet established by mocked-pool tests.
- Netlify Git/branch/commit binding was not refreshed in this snapshot. Previous deployment metadata described an upload-origin deployment with null commit/branch; treat source binding as UNVERIFIED until refreshed.
- Lovable, Base44, Asana and Linear are PENDING_REFRESH for this snapshot.

## 7. Credential hygiene event

A GitLab project metadata response included a sensitive runner-credential field. The value is intentionally not reproduced, stored or re-used here. Treat the field as a potential exposure. No revocation, rotation, role change or runner reconfiguration was performed. The owner must decide whether the credential remains valid and authorize remediation. Repository/CI file review and a non-disclosing validity check remain outstanding.

## 8. Required next source decisions

1. Owner decision on the KRATT PRIME canonical repository and per-module ownership.
2. Reconcile AURA root and nested copies with the official AURA repo using content/ancestry evidence.
3. Map GOLIATH OS application boundaries separately from the KRATT kernel specimen.
4. Confirm Lovable, Netlify, Base44, Asana and Linear source/issue mapping with fresh connector reads.
5. Assign NNN a repository only after executable source and acceptance tests are found.
6. Keep all external writes disabled until request-bound authorization and evidence are independently verified.
