# 3XTRINITY SOFTWARE — canonical source registry

**Snapshot:** 2026-12-03, refreshed after KRATT PRIME PR #82 and GitLab MRs !49/!50  
**Evidence:** GitHub branch/PR/workflow reads; GitLab branch/pipeline/job reads  
**Decision status:** repositories and module paths mapped; KRATT PRIME canonical-repository ownership decision remains open

## 1. Registry rules

- Repository identity, product identity, deployment identity and runtime identity are separate.
- A personal fork is not silently promoted over its parent; a parent repository is not silently promoted over a fork.
- A module path inside a monorepo is not an independent repository.
- A UI route, catalog record, mock, unit test or historical pipeline is not proof of a live integration.
- Every repository head and review state is time-bound. Values not refreshed in this snapshot are explicitly marked as last-known or pending refresh.
- This registry is descriptive. It cannot authenticate providers, grant capabilities, deploy software or enable external writes.

## 2. KRATT PRIME repository relationship and decision

| Field | Personal repository | Organization repository |
|---|---|---|
| Repository | antonioportfelli-boop/KRATT-PRIME | 3XTRINITY-CORPORATION-AND-SOFTWARE/KRATT-PRIME |
| Relationship | Personal fork | Fork parent / organization history |
| Default branch | main | main |
| Observed HEAD | 27a5490bc4b4a703b4a4fd62c0e3db0e77d01460 (2026-12-03 09:39:15Z) | e0f1510e4aec2c2437404b7c88030a189fb5a340 (last fetched 2026-12-03; commit authored 2026-11-29) |
| Branch protection | NOT ENABLED; required checks enforcement is off | NOT ENABLED; required checks enforcement is off |
| Interim role | Active integration / governance candidate | Separate implementation history; compare and reconcile by module |
| Canonical decision | OWNER_DECISION_REQUIRED | OWNER_DECISION_REQUIRED |

The repositories have independent histories and unique implementation areas. The last recorded cross-fork comparison in the prior registry snapshot is not a refreshed current delta. Do not merge full trees, reset either history, or blindly cherry-pick. Reconcile module-by-module against explicit interfaces, tests and provenance.

**Governance consequence:** the personal KRATT PRIME main branch is writable and currently unprotected. The organization KRATT PRIME main branch was also returned as unprotected. No branch-protection policy was changed in this work.

## 3. Current repository and branch evidence

| Product / system | Repository | Observed branch and HEAD | Evidence / status |
|---|---|---|---|
| KRATT PRIME — personal | antonioportfelli-boop/KRATT-PRIME | main — 27a5490bc4b4a703b4a4fd62c0e3db0e77d01460 | Current at refresh; PR #82 merge commit; push CI completed successfully |
| KRATT PRIME — organization | 3XTRINITY-CORPORATION-AND-SOFTWARE/KRATT-PRIME | main — e0f1510e4aec2c2437404b7c88030a189fb5a340 | Branch read succeeded; last commit observed 2026-11-29; distinct history; protection off |
| KRATT FABRIC / customer application | ARHIDEKT/my-side-project | main — d5fb9ff1ab9edf3f388e3fca5d71826aaca2adb9 | Current at refresh; main protected; MRs !49 and !50 merged; pipelines #412/#413 success with non-blocking formatting warnings |
| GOLIATH OS | goliath-os1/goliath-os | main — 636062af523c4c27ba0c747b77b822c2163c1844 | Last-known value from earlier snapshot; NOT_REFRESHED in this pass; no privileged live host connection verified |
| STEEL | 3XTRINITY-CORPORATION-AND-SOFTWARE/STEEL-3XTRINITY-CORPORATION-OFFICIAL-APP- | main — 12fe999789fe7c415baa6a09139a95d8e3f4acc7 | Last-known value from earlier snapshot; PR #90 had merged; NOT_REFRESHED in this pass |
| FRAME.9 | antonioportfelli-boop/FRAME.9 | main — 4fca91b73abdebf0c882266cd4877df4563b471c | Last-known value from earlier snapshot; NOT_REFRESHED in this pass |
| AURA | 3XTRINITY-CORPORATION-AND-SOFTWARE/AURA-3XTRINITY-CORPORATION-SOFTWARE-OFFICIAL-visualizer-programm | main — 22caaeac17bf157cc6354d570f574bff2731e644 | Last-known value from earlier snapshot; NOT_REFRESHED in this pass |

A value marked NOT_REFRESHED is not evidence that the corresponding branch is unchanged. Refresh that repository before using its SHA for a merge, deployment, or source-of-truth decision.

## 4. KRATT PRIME merge and CI ledger

| PR | Scope | State | Merge commit |
|---|---|---|---|
| #78 | Wave 7 governed read-only integration foundation | MERGED | bb3464b685d83f851b73e3ffc680d7b6b417a8ce |
| #79 | Wave 8 source reconciliation and KRATT/AURA identity repair | MERGED | 4b55291b8822dcea75769a3aabdc3ed39efca1f9 |
| #80 | Wave 8 dependency security floor enforcement | MERGED | a419eec151d06fe893feb98b7ffb8c6b9142491e |
| #82 | Patched Vite and source-map-js dependency promotion | MERGED | 27a5490bc4b4a703b4a4fd62c0e3db0e77d01460 |

PR #82 promoted Vite to 8.4.1 and source-map-js to 1.3.0 in the committed manifest/lockfile. The isolated dependency audit reported zero vulnerabilities at the time of that run. The exact merge-commit push CI completed successfully, including Node 22 install, contract tests, syntax checks, typecheck and build.

PR #81 is an obsolete Draft registry proposal. It targets the old feature branch feature/wave7-post-merge-stabilization-2026-12-03 and records pre-merge PR states and old branch heads. It must not be merged. This refreshed registry supersedes it.

## 5. GitLab merge and pipeline evidence

| MR | Scope | State | Merge commit |
|---|---|---|---|
| !49 | P0 CI quality gates fail closed | MERGED | 89145fbed2e087e7ff4794f7bc791198acf54bab |
| !50 | Wave 8 P0 runner credential hygiene documentation | MERGED | d5fb9ff1ab9edf3f388e3fca5d71826aaca2adb9 |

GitLab main is protected and currently points to d5fb9ff1ab9edf3f388e3fca5d71826aaca2adb9.

| Pipeline | Commit | Final state | Blocking jobs | Non-blocking debt |
|---|---|---|---|---|
| #412 | 89145fbed2e087e7ff4794f7bc791198acf54bab | SUCCESS_WITH_WARNINGS | repo_governance, kratt_unit, contracts_unit, quality_baseline, build_smoke, evidence_capsule all succeeded | format_debt_report failed with allow_failure=true |
| #413 | d5fb9ff1ab9edf3f388e3fca5d71826aaca2adb9 | SUCCESS_WITH_WARNINGS | repo_governance, kratt_unit, contracts_unit, quality_baseline, build_smoke, evidence_capsule all succeeded | format_debt_report failed with allow_failure=true |

The formatting report is technical debt, not a blocking regression under the current CI policy. Do not describe either pipeline as completely warning-free.

## 6. Product and module ownership map

| Product / module | Verified source path | Repository owner | Classification / limit |
|---|---|---|---|
| KRATT PRIME core | packages/kratt-core | Both KRATT PRIME trees; divergent histories | Central authorization/orchestration authority; canonical repo decision still open |
| KRATT PRIME runtime | packages/kratt-runtime | KRATT PRIME trees | Runtime component; cross-repository parity not established |
| KRATT PRIME Console | products/kratt-prime-console | Personal KRATT PRIME | Separate local-first UI; sample data remains DEMO |
| KRATT FABRIC | src/lib/kratt, src/lib/kratt-status.functions.ts | ARHIDEKT/my-side-project | Customer-facing control plane |
| FRAME.9 | Separate FRAME.9 repository plus src/routes/_authenticated/frame9.tsx | Personal FRAME.9 repo; GitLab project contains customer UI surface | Runtime product and portal surface are distinct |
| GOLIATH OS | Separate goliath-os1/goliath-os repository | GOLIATH OS GitLab group | Host/operational intelligence product |
| GOLIATH kernel specimen | packages/goliath-kernel | Personal KRATT PRIME | Experimental component, not GOLIATH OS |
| STEEL | STEEL repository root and studio modules | STEEL organization repository | Music production/audio product |
| CERBERUS | cerberus/core/decide.ts and related policy/receipt modules | STEEL repository | Trust/decision subsystem; not a competing central authorization authority |
| AURA official | AURA repository src/ | AURA organization repository | Separate visualizer product |
| AURA embedded shell | src/App.tsx and trinitywayve-aura/ | Personal KRATT PRIME | Embedded copies; canonical copy relationship remains unverified |
| PANDORA | src/routes/pandora.tsx and drizzle/migrations/0010_pandora_ledger.sql | ARHIDEKT/my-side-project | Finance sandbox module |
| TRINITY EDGE / EdgeFlow | src/lib/platform/edgeflow-engine.ts and EdgeFlow UI | ARHIDEKT/my-side-project | Edge module source; live hardware link unverified |
| MÕTLEMINE | packages/kratt-core/src/motlemine-engine.mjs | Personal KRATT PRIME tree | Reasoning component; evaluation completeness not established |
| SIPA-11 | packages/kratt-core/src/semantic-integrity.mjs | Personal KRATT PRIME tree | Semantic integrity component |
| SMF-01 | packages/kratt-core/src/semantic-morphosis.mjs | Personal KRATT PRIME tree | Semantic transformation component |
| CHIRO-X | packages/kratt-core/src/chiro-x.mjs | Organization KRATT tree | Multimodal interpretation component |
| ARTHAUSE | packages/kratt-core/src/arthause-pipeline.mjs | Organization KRATT tree | Hardware-aware output pipeline; execution remains restricted |
| NNN | No verified canonical path/repository found | UNASSIGNED | NOT_VERIFIED; do not claim implemented |

## 7. Runtime and connector readiness

- A merged connector adapter or a successful GitHub/GitLab API read is not proof of a KRATT-host authenticated integration.
- KRATT Wave 7 remote-MCP adapter entries remain blocked where the transport requires POST but the current external-network policy permits GET only.
- Fixed HTTPS GET provider adapters still require server-owned principal, tenant, credential, policy, rate-limit, outbox-lease and evidence composition.
- A provider is not VERIFIED_READ_ONLY until the KRATT runtime executes the read and persists its result with a verifiable audit receipt.
- Supabase RLS and cross-tenant isolation remain unverified.
- Real PostgreSQL 16 integration is not established by mocked-pool tests.
- Netlify Git/branch/commit binding remains pending refresh; earlier deployment metadata described an upload-origin deployment with null branch/commit.
- Lovable, Base44, Asana and Linear integrations remain PENDING_REFRESH until re-read through their respective connections.

## 8. Credential hygiene event

A GitLab project metadata response previously included a sensitive runner-credential field. Its value is intentionally not reproduced, copied, tested, logged or stored here. The metadata observation alone does not prove that the credential is valid or that it was misused.

MR !50 documents the exposure surface only. No credential was revoked or rotated, no runner was reconfigured, and no incident-closure evidence has been collected. The owner must identify the affected runner without copying the credential, review ownership/scope/tags/protection/executor and relevant history, then revoke/replace it through the approved secret-management process if it is valid or its status remains uncertain. Verify the old value is no longer accepted without disclosing it. Do not mark this event closed until the owner has supplied evidence.

## 9. Required next actions

1. **P0 — GitHub branch governance:** enable protection for personal KRATT PRIME main with required status checks, disallow force-push and deletion, and require review as appropriate. The branch is currently unprotected; no setting was changed in this work.
2. **P0 — runner credential hygiene:** owner-led validity/impact review and approved rotation if required; produce non-secret evidence of remediation.
3. **P1 — formatting debt:** inspect and reduce the Prettier failures surfaced by format_debt_report without weakening the blocking quality/build gates.
4. **P1 — source ownership:** decide the canonical KRATT PRIME repository and define module-level ownership/merge rules for the personal and organization histories.
5. **P1 — runtime proof:** add reproducible PostgreSQL 16 and tenant-isolation tests, and execute genuine read-only provider probes that persist evidence receipts.
6. **P2 — ecosystem refresh:** re-read GOLIATH OS, STEEL, FRAME.9, AURA, Netlify, Lovable, Base44, Asana and Linear before claiming their latest state.
7. Keep production deployment, external writes, credential changes, role changes and database migrations outside this registry task.

**Change boundary for this snapshot:** documentation only in a feature branch; no push to main, no merge, no production deploy, no branch-protection change, no secret rotation, no role change and no database migration.
