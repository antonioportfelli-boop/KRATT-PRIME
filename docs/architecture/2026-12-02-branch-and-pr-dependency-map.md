# Branch and PR dependency map — 2026-12-02

## GitLab — customer application

| MR | Source | Target | Observed head/state | Handling |
|---|---|---|---|---|
| !49 | `feature/p0-ci-truth-gates-2026-12-02` | `main` | `9bd06084de904d52ab7254e6e1f242e22d1e6447`; Draft | Continue existing MR; no duplicate |
| !47 | `Frame.9` | `main` | `f5ba02d115c44939b48267d2b64f91cb81c2ffbb`; conflicts and failed latest pipeline | Review/rebase separately |
| !41 | `1-add-safe-github-packages-npm-registry-routing` | `main` | `f86728dec39fa140b91916a47166ae186c606e12`; conflicts and failed latest pipeline | Review/rebase separately |
| !17 | STE-60 production gates | `main` | `d903de75812eafd0...`; conflicts and failed latest pipeline | No production operation; review separately |
| !2 | KOLJAT homepage / STEEL / Duo | `main` | `ea5a3c577b1c12f2e96b96811501d711e2fbcbfd`; conflicts and failed latest pipeline | Preserve; review path overlap |

MR !49 is based on protected GitLab main SHA `48c1e41c1a84bdf5e4d575afc63e75fa7182eab8`. It remains Draft. Pipeline #409 on `9bd06084de904d52ab7254e6e1f242e22d1e6447` passed all blocking jobs; the separate formatting report returned a non-blocking failure for 194 files.

## GitHub — personal KRATT PRIME

| PR | Head / role | Current evidence and dependency |
|---|---|---|
| #73 | `repair/main-package-manifest-2026-11-29`, `f3b35c9413ff29214f408eb35afccb715be41f3b` | Draft; five recorded workflow runs passed on this exact head; integration branch base |
| #74 | GitLab/TinyFish read-only MCP bridge, `c97143ad001894acb5df70035f405b549dc6f148` | Draft; exact-head workflows failed; mock-focused transport, not proof of live host authorization |
| #75 | Static cross-platform connector catalogue, `fbc0d8d2fb7db844f0a81b9dfda79a587c242d42` | Draft; exact-head workflows failed; catalogue is not a live registry |
| #76 | Source-of-truth audit, `c8bf9bbf7c4e5954799e7576c12c30653db3c868` | Draft; exact-head workflows failed; use as an audit input, not an unquestioned fact |
| #67 | Adapter registration / outbox work | Draft and non-mergeable; stacked on WP-04 adapter-contract foundation |
| #58 | PostgreSQL runtime / lease work | Draft and non-mergeable against a stale main base; migrations not applied |
| #46 / #41 / #38 / #36 | Observatory/runtime chain | Stacked dependencies; multiple non-mergeable bases |

## New governed adapter work

Branch: `feature/governed-readonly-provider-adapters-2026-12-02`

Base SHA: `f3b35c9413ff29214f408eb35afccb715be41f3b` (PR #73 head).

This branch is explicitly stacked on Draft PR #73. Do not merge it until #73 is reviewed and merged or its equivalent baseline has been independently established. It must not be retargeted directly to main without rechecking ancestry and CI.

## Reconciliation rules

- No force pushes, protected-branch writes, merges or PR closures.
- No cross-history cherry-pick between personal and organization KRATT PRIME until file-level conflicts and ownership are reviewed.
- A green focused test suite does not establish a green complete repository.
- PR status, base/head SHA and CI must be refreshed immediately before any later review or merge decision.
