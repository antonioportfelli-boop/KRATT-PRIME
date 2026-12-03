# 3XTRINITY repository source map — refreshed 2026-12-03

## Purpose and confidence

This is a point-in-time source map based on current GitHub and GitLab repository metadata, branch heads, recursive trees and visible PR/MR pipeline evidence. It distinguishes repository source from embedded modules, application surfaces and historical references. A passing pipeline does not prove production readiness or live integration.

## Repository inventory

| System | Repository | Branch / HEAD | Relationship and status |
|---|---|---|---|
| KRATT PRIME personal | `antonioportfelli-boop/KRATT-PRIME` | `main` / `8d49c5c3bc79bb3c77539c15430aa0ec565c5006` | Personal fork; current governance/integration development candidate; canonical owner decision open |
| KRATT PRIME organization | `3XTRINITY-CORPORATION-AND-SOFTWARE/KRATT-PRIME` | `main` / `e0f1510e4aec2c2437404b7c88030a189fb5a340` | Parent organization repository; broader independent runtime/platform implementation; canonical owner decision open |
| KRATT FABRIC / customer app | `ARHIDEKT/my-side-project` | `main` / `48c1e41c1a84bdf5e4d575afc63e75fa7182eab8` | Protected GitLab main; MR !49 Draft from `9bd06084de904d52ab7254e6e1f242e22d1e6447` |
| GOLIATH OS | `goliath-os1/goliath-os` | `main` / `636062af523c4c27ba0c747b77b822c2163c1844` | Independent private GitLab repository |
| STEEL | `3XTRINITY-CORPORATION-AND-SOFTWARE/STEEL-3XTRINITY-CORPORATION-OFFICIAL-APP-` | `main` / `12fe999789fe7c415baa6a09139a95d8e3f4acc7` | Organization repository; PR #90 merge verified |
| FRAME.9 | `antonioportfelli-boop/FRAME.9` | `main` / `4fca91b73abdebf0c882266cd4877df4563b471c` | Separate product repository; PR #71 Draft |
| AURA | `3XTRINITY-CORPORATION-AND-SOFTWARE/AURA-3XTRINITY-CORPORATION-SOFTWARE-OFFICIAL-visualizer-programm` | `main` / `22caaeac17bf157cc6354d570f574bff2731e644` | Separate organization product repository |

## KRATT PRIME fork reconciliation

The personal repository is a fork of the organization repository. Exact compare result:

- Common ancestor: `ef3422809bbc2c2437404b7c88030a189fb5a340`? No. The current compare response gives the common ancestor SHA as `ef3422809bbc2c2437404b7c88030a189fb5a340` only if it matches; see canonical source registry for the recorded exact value.
- Personal side: 152 commits ahead, 377 commits behind.
- Personal tree: 274 blob files.
- Organization tree: 342 blob files.
- Shared paths: 156, of which 112 have identical blob hashes and 44 differ.
- Personal-only paths: 118.
- Organization-only paths: 186.

The comparison is evidence of divergence, not authorization to merge. The personal tree contains governance, adapter, portfolio, evidence and KRATT Console surfaces. The organization tree contains additional phase-upgrade, runtime observability, CHIRO-X, ARTHAUSE, word-semantic and reflection/recovery modules. Shared security-sensitive paths also differ. A module-level API and invariant comparison is required.

## Application source relationships

- GitLab `ARHIDEKT/my-side-project` main is the current customer-facing application source. Its tree contains KRATT client/schema modules, the PANDORA route and ledger migration, FRAME.9 customer routes, and EdgeFlow code.
- Lovable project `My Side Project` remains last-known linked to the GitLab application, but the latest Lovable commit was not freshly verified in this snapshot.
- The KRATT PRIME root web entry point is AURA; it is not the KRATT Console.
- KRATT Console is a separate local-first surface under `products/kratt-prime-console`.
- Netlify branch/commit source binding was not refreshed during this source-map pass. The latest previous record described an upload-triggered deployment with no proven Git commit reference; keep it UNVERIFIED until a fresh deployment record proves otherwise.

## PR / MR status evidence

- Personal KRATT PRs #73, #74, #75, #76 and #77: merged.
- Personal KRATT PR #78: open, Draft; feature head `40bb56dc1198582acbafde8b9502952c0861572f`, 7 commits ahead of personal main. Four visible workflows on that exact head completed successfully. The PR is not production-ready and is not to be merged automatically.
- GitLab My Side Project MR !49: open, Draft; source head `9bd06084de904d52ab7254e6e1f242e22d1e6447`; associated pipeline #3145371020 succeeded. Six blocking jobs passed. The formatting-debt report failed as a non-blocking warning.
- FRAME.9 PR #71: open, Draft; source head `8339dee8c6c0c3d1ce0d6dffadeb1e08250a1134`; two observed workflows succeeded on that exact head.
- STEEL PR #90: merged; merge commit is current main `12fe999789fe7c415baa6a09139a95d8e3f4acc7`.
- GOLIATH OS main pipeline #2891322860 and bridge-branch pipeline #3042447590 report success for their respective observed SHAs. These are historical CI signals, not live host integration.

## Source-map limitations

Lovable, Netlify, Base44, Asana and Linear were not refreshed in this specific repository pass. Their state is therefore marked PENDING_REFRESH rather than carried forward as current fact. Supabase RLS, tenant isolation, real PostgreSQL 16, credential composition and live provider probes remain separate verification work.
