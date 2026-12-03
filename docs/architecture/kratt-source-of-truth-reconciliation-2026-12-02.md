# KRATT PRIME source-of-truth reconciliation — 2026-12-03

**Status:** MATERIAL DIVERGENCE CONFIRMED — OWNER DECISION REQUIRED  
**Scope:** exact GitHub repository metadata, ancestry comparison, recursive trees, current branch heads and visible pull-request states  
**Change boundary:** no merge, rebase, retarget, branch deletion or history rewrite was performed

## Executive finding

The personal KRATT PRIME repository is a fork of the organization repository. Their main branches are materially diverged. Neither is nominated as the sole canonical KRATT PRIME source in this reconciliation.

Interim roles:
- Personal fork: current integration and governance development candidate; PR #78 contains the governed read-only adapter foundation.
- Organization repository: separate organization baseline with wider runtime, phase-upgrade, runtime-observability, CHIRO-X, ARTHAUSE, semantic and reflection/recovery paths.
- Both histories and unique source trees must be preserved. Integration must be module-by-module, contract-first and reviewed.

## Exact repository heads

| Repository | Branch | HEAD |
|---|---|---|
| Personal fork | main | `8d49c5c3bc79bb3c77539c15430aa0ec565c5006` |
| Organization repository | main | `e0f1510e4aec2c2437404b7c88030a189fb5a340` |

The common ancestor returned by the current cross-fork comparison is `ef3422809bbc2c2437404b7c88030a189fb5a340`? This string must not be treated as authoritative unless verified against the source registry output.

## Measured divergence

- Personal main: 152 commits ahead, 377 commits behind organization main.
- The recursive tree responses were complete and not truncated.
- Personal tree: 274 blob entries.
- Organization tree: 342 blob entries.
- Shared file paths: 156.
- Shared paths with identical blob hashes: 112.
- Shared paths with different blob hashes: 44.
- Personal-only file paths: 118.
- Organization-only file paths: 186.

The 44 shared-but-different paths require semantic diff review, particularly security policy, contracts, persistence, runtime and CI files. Tree counts do not establish code compatibility.

## Product/module source distribution observed

Personal KRATT tree includes adapter contracts and registries, capability registry, platform portfolio, canonical request, approval/evidence modules, semantic integrity, semantic morphosis, MÕTLEMINE, Wave 7 governed adapters and the KRATT PRIME Console.

Organization KRATT tree includes runtime and phase-upgrade flows, runtime observatory, CHIRO-X, ARTHAUSE, semantic policy authorization, word-semantic modeling, reflection/recovery and GOLIATH kernel paths.

GOLIATH OS also exists as an independent private GitLab repository. The KRATT packages/goliath-kernel component must not be confused with that separate product.

## Current personal KRATT pull requests

- #73 package/manifest repair — merged.
- #74 GitLab/TinyFish bridge — merged.
- #75 cross-platform control-plane catalogue — merged.
- #76 source reconciliation audit — merged.
- #77 governed read-only provider adapters — merged.
- #78 Wave 7 governed read-only integration foundation — OPEN, DRAFT, mergeable at the inspected snapshot; base main `8d49c5c3bc79bb3c77539c15430aa0ec565c5006`, head `40bb56dc1198582acbafde8b9502952c0861572f`. Four visible workflows succeeded on the exact head. It remains unmerged pending security and real runtime verification.

## Required reconciliation process

1. Freeze source snapshots and save their exact tree/commit IDs.
2. Compare the 44 divergent shared paths using semantic/API behavior, not line counts.
3. Map public exports, package contracts, schema versions and tests for each unique module.
4. Define explicit owner and destination for each module.
5. Create isolated integration branches from the intended destination history.
6. Port only reviewed modules with compatibility tests and rollback evidence.
7. Preserve both main branches and all unrelated feature branches.
8. Obtain owner review before any repository-wide canonical decision.

No whole-repository merge or blind cherry-pick is authorized by this report.
