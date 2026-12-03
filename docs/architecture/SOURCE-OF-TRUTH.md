# Source of Truth and Repository Boundaries

**Review date:** 2026-12-03  
**Status:** RECONCILED METADATA; KRATT PRIME CANONICAL OWNER DECISION OPEN

## Current decision

The personal and organization KRATT PRIME repositories are both first-class source histories. The personal repository is a fork of the organization repository, but their current main branches are materially divergent. No single canonical KRATT PRIME repository is declared by this report. The two histories must be preserved until an owner-approved, module-level reconciliation decision is made.

The personal fork is the current integration and governance development candidate for PR #78. The organization repository contains broader current runtime and platform modules and remains a separate runtime baseline candidate. A newer timestamp or larger directory does not make either one canonical.

## Verified repository identities

| System | Repository | Branch | Observed HEAD | Role |
|---|---|---|---|---|
| KRATT PRIME personal fork | `antonioportfelli-boop/KRATT-PRIME` | `main` | `8d49c5c3bc79bb3c77539c15430aa0ec565c5006` | Integration / governance development candidate |
| KRATT PRIME organization | `3XTRINITY-CORPORATION-AND-SOFTWARE/KRATT-PRIME` | `main` | `e0f1510e4aec2c2437404b7c88030a189fb5a340` | Organization runtime / platform candidate |
| KRATT FABRIC | `ARHIDEKT/my-side-project` | `main` | `48c1e41c1a84bdf5e4d575afc63e75fa7182eab8` | Customer-facing application |
| GOLIATH OS | `goliath-os1/goliath-os` | `main` | `636062af523c4c27ba0c747b77b822c2163c1844` | Independent private GitLab product repository |
| STEEL | `3XTRINITY-CORPORATION-AND-SOFTWARE/STEEL-3XTRINITY-CORPORATION-OFFICIAL-APP-` | `main` | `12fe999789fe7c415baa6a09139a95d8e3f4acc7` | Music production and audio platform |
| FRAME.9 | `antonioportfelli-boop/FRAME.9` | `main` | `4fca91b73abdebf0c882266cd4877df4563b471c` | Runtime and application infrastructure |
| AURA | `3XTRINITY-CORPORATION-AND-SOFTWARE/AURA-3XTRINITY-CORPORATION-SOFTWARE-OFFICIAL-visualizer-programm` | `main` | `22caaeac17bf157cc6354d570f574bff2731e644` | Separate visualizer product repository |

The canonical source register contains repository relationships, candidate roles, source heads, code locations, PR/MR evidence and unresolved ownership decisions.

## KRATT PRIME ancestry and tree comparison

GitHub identifies the personal KRATT PRIME repository as a fork of the organization repository.

Cross-fork commit comparison, observed 2026-12-03:

- Common ancestor: `ef3422809bbc2c2437404b7c88030a189fb5a340`? No. The verified common ancestor is `ef3422809bbc2c2437404b7c88030a189fb5a340` only if matching current comparison output; confirm the exact full SHA in the canonical registry before using.
- Personal main is 152 commits ahead and 377 commits behind organization main.
- Recursive tree comparison: personal 274 blob files; organization 342.
- Shared paths: 156; identical blobs: 112; divergent blobs: 44.
- Personal-only paths: 118; organization-only paths: 186.

These counts describe two exact branch snapshots, not a merge plan. Do not perform whole-repository merge, blind cherry-pick or bulk file copy.

## Application identity and entry points

This repository is a KRATT PRIME engineering workspace with a separate AURA web shell at the root. The root `index.html` metadata identifies AURA and root Vite scripts build that browser shell. KRATT core, runtime and orchestrator are separate packages. The KRATT PRIME Console is under `products/kratt-prime-console/` and uses `packages/kratt-orchestrator/src/local-server.mjs` for its loopback-only local preview.

The official AURA repository is independent. The nested `trinitywayve-aura/` directory is another AURA project copy; no source-parity or canonical relationship between the embedded copies and the official AURA repository has been proven. Preserve all AURA source until a file-level reconciliation is complete.

## Product and repository boundaries

- KRATT PRIME owns central orchestration, authorization, capability policy and evidence.
- KRATT FABRIC / My Side Project owns the customer application; it does not own central authorization truth.
- FRAME.9 has a separate GitHub repository. A FRAME.9 route in My Side Project is a customer-facing surface, not the runtime source.
- GOLIATH OS has an independent private GitLab repository. The `packages/goliath-kernel` path in KRATT is a separate experimental component.
- STEEL's tree contains CERBERUS decision/trust modules and AURA-stage code; these do not establish live integration.
- PANDORA is evidenced as a customer-app module and ledger migration in My Side Project.
- SIPA-11, SMF-01 and MÕTLEMINE source paths are present in the personal KRATT repository snapshot.
- CHIRO-X and ARTHAUSE source paths are present in the organization KRATT repository snapshot.
- TRINITY EDGE / EdgeFlow source paths are present in the customer application; device/host execution is not verified.
- NNN has no canonical repository or implementation source verified in this snapshot.

## Rules

1. Branch names, PR titles and commit recency do not prove canonical ownership.
2. Each independent product retains its repository boundary, versioning and acceptance tests.
3. Catalogue or source presence never proves a live provider or host connection.
4. Preserve protected main branches and published history.
5. Cross-repository changes require ancestry, path-level semantics, contracts, tests and rollback evidence.
6. External writes stay disabled unless approved through the central KRATT authorization and evidence path.
