# Forge Control Desk Wave 5 — branch handoff

This branch contains the first reviewable upstream handoff artifact for the Forge Control Desk work.

## Verified facts

- Canonical organization repository: `3XTRINITY-CORPORATION-AND-SOFTWARE/KRATT-PRIME`.
- Canonical default branch observed: `main` at `cae8d89240dd0e4d1d668cc68990ec6e4a0bc9cf`.
- Writable fork: `antonioportfelli-boop/KRATT-PRIME`.
- Fork `main` at branch creation: `782373cd7760a12141c75655dd890313c30f3021`.
- Feature branch: `feature/forge-control-desk-wave5-2026-11-28`.
- First commit: `14495d1b3b093fbe754378024586fe4f9b81f9b4`.
- Current change: `docs/forge/CONTROL-DESK-WAVE5-IMPLEMENTATION-CONTRACT.md`.
- The canonical organization repo reports push permission through the connector, but Git Ref creation returned HTTP 403 Resource not accessible by integration. The feature branch was therefore created in the writable personal fork.

## Critical divergence warning

The fork's main commit differs from the canonical organization's main commit. This branch is not represented as based on the organization's current main. Review and reconcile history before any upstream integration. Do not assume a clean fast-forward or cherry-pick without comparing the commits and changed paths.

## Scope of this handoff

The contract documents the implementation boundary, trusted policy requirements, Forge CLI command contract, malformed-manifest recovery procedure, Control Desk UI states, API security requirements, required negative tests and completion criteria.

This is a documentation-only handoff. It does not claim Forge CLI implementation, live backend routes, CI execution or Netlify preview. It does not change production, secrets, either main branch, or external systems.
