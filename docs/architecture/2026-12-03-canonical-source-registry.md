# Canonical source registry — 2026-12-03

> Status: **PARTIAL / EVIDENCE-BASED**. This register records only repository state directly rechecked on 2026-12-03. It is not a declaration that every portfolio product has been reconciled. Unverified entries remain explicitly pending.

## Governance rules

- A repository's newest timestamp or SHA does not alone establish canonical ownership.
- Product identity, repository ownership, ancestry, branch role, release path and maintainership must all agree before promotion.
- Personal forks and organization repositories remain separate until a reviewed reconciliation decision.
- No protected branch, deployment, external write capability or production resource was changed during this registry update.
- Last-known observations are not live connection proof.

## Verified repository records

| Product / system | Repository | Current observed default branch | Ownership / role | Current evidence | Decision |
|---|---|---|---|---|---|
| KRATT PRIME | https://github.com/antonioportfelli-boop/KRATT-PRIME | `main` = `8d49c5c3bc79bb3c77539c15430aa0ec565c5006` | Personal fork; GitHub API identifies organization repository as parent | Fork relationship verified; PR #78 is open Draft; feature head `43179c238d8d37149b2ceba6b69d939bda11e63d`; four associated workflows completed successfully | **Active engineering fork; canonical ownership unresolved** |
| KRATT PRIME organization counterpart | https://github.com/3XTRINITY-CORPORATION-AND-SOFTWARE/KRATT-PRIME | `main` = `e0f1510e4aec2c2437404b7c88030a189fb5a340` | Organization parent repository | Fork parent verified; branch main observed | **Organization-owned counterpart; reconciliation required** |
| My Side Project / KRATT Fabric customer app | https://gitlab.com/ARHIDEKT/my-side-project | `main` = `48c1e41c1a84bdf5e4d575afc63e75fa7182eab8` | GitLab project under ARHIDEKT | Protected default branch; MR !49 Draft; source head `9bd06084de904d52ab7254e6e1f242e22d1e6447`; pipeline #409 passed with warnings on that exact head | **Canonical customer-app repository pending product-owner confirmation; main unchanged** |
| FRAME.9 | https://github.com/antonioportfelli-boop/FRAME.9 | `main` = `4fca91b73abdebf0c882266cd4877df4563b471c` | Personal repository | Default branch SHA rechecked; prior PR #71 remains to be refreshed separately | **Observed source; release readiness not established** |
| STEEL | https://github.com/3XTRINITY-CORPORATION-AND-SOFTWARE/STEEL-3XTRINITY-CORPORATION-OFFICIAL-APP- | `main` = `12fe999789fe7c415baa6a09139a95d8e3f4acc7` | Organization product repository | New main commit observed 2026-12-03; commit message records Track Trio Motor work associated with PR #90 | **Organization product repository; latest main advanced since prior baseline** |
| GOLIATH OS | https://gitlab.com/goliath-os1/goliath-os | `main` exists and is protected | Organization/group project | Project metadata and protected main branch verified; exact main SHA and bridge branch SHA still require a concise commit-level refresh | **Repository verified; runtime bridge not yet reconciled** |

## KRATT PRIME fork divergence

GitHub's compare endpoint reports the personal fork and organization parent as **diverged**, with a common merge base:

- Merge base: `ef3422809bbc54381a9ca3a15904727074ca0b16`
- Personal fork main: `8d49c5c3bc79bb3c77539c15430aa0ec565c5006`
- Organization main: `e0f1510e4aec2c2437404b7c88030a189fb5a340`
- Compared personal-main to organization-main: **152 commits ahead and 377 commits behind** in the returned comparison.

This comparison is a warning against blind cherry-picking or automatic synchronization. It does not establish that either side is functionally superior. The next reconciliation must inspect both trees, package manifests, security boundaries, migrations, workflows and product identity, then propose a reviewed merge strategy without rewriting history.

## Open review work

- Personal KRATT PRIME PR #78: https://github.com/antonioportfelli-boop/KRATT-PRIME/pull/78 — OPEN, DRAFT; head `43179c238d8d37149b2ceba6b69d939bda11e63d`. Latest inspected workflows: CI, KRATT PRIME CI, KRATT hardening checks and performance integration benchmark all completed successfully. This does **not** establish live provider authentication or PostgreSQL 16 validation.
- My Side Project MR !49: https://gitlab.com/ARHIDEKT/my-side-project/-/merge_requests/49 — OPEN, DRAFT; exact head pipeline #409 passed with warnings. Formatting debt remains separately reported and non-blocking.

## Product ownership map — pending verification

The following product identities are preserved, but their current canonical repository URLs, owners, branch heads and independent acceptance-test locations must be refreshed before they can be called reconciled:

- KRATT FABRIC — control plane / customer-facing module management
- GOLIATH OS — host and Linux operational layer
- AURA — independent visual-presence application
- CERBERUS — trust and security enforcement component under KRATT authority
- PANDORA — finance sandbox and ledger
- TRINITY EDGE — edge execution and device/network interfaces
- MÕTLEMINE — reasoning engine
- CHIRO-X — multimodal interpretation
- SIPA-11 — semantic integrity
- SMF-01 — Semantic Morphosis Fabric
- ARTHAUSE — multimodal/hardware-aware output
- NNN — evidence-driven information intelligence

AURA remains a separate product. The personal KRATT fork's inspected root `package.json` is named `trinitywayve-aura`, and its root README identifies AURA, while the repository also contains KRATT core/orchestrator packages and Wave 8 scripts. This is a real root-identity/packaging mismatch. Do not rename or delete AURA; resolve the repository/application ownership boundary in a dedicated, tested work package after checking both divergent trees.

## Remaining evidence required

1. Full path-level tree and dependency/manifest comparison for both KRATT repositories.
2. Explicit owner decision for the KRATT PRIME canonical repository and fork synchronization policy.
3. Refresh of FRAME.9 PR #71, STEEL PR #90, GOLIATH runtime bridge, and all current CI heads.
4. Verified repository ownership and independent tests for every listed product.
5. Netlify deployment-to-commit binding; the previously observed upload-triggered production deployment remains unbound until proven.
6. Asana and Linear issue-to-commit mapping; project status alone is not implementation evidence.

## Change record

- Registry authored from read-only GitHub/GitLab metadata and file inspection on 2026-12-03.
- This document is a partial, honest source register, not a claim of complete portfolio reconciliation.
- No production deployment, merge, secret rotation, permission change, database migration or protected-main write was performed.
