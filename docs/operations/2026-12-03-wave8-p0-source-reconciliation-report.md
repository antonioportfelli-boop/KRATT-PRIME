# Wave 8 P0 — source reconciliation and identity repair

**Baseline:** personal KRATT PRIME main `8d49c5c3bc79bb3c77539c15430aa0ec565c5006`  
**Branch:** `feature/wave8-p0-source-reconciliation-identity-2026-12-03`  
**Work package:** WP-01 + WP-02  
**Status:** IMPLEMENTED_NOT_VERIFIED — exact-head CI pending

## Implemented

- Added a current canonical source registry and refreshed the existing source map, source-of-truth and ecosystem architecture records.
- Recorded the exact KRATT personal/org fork divergence, current repository heads, branch/MR states and observed pipeline signals.
- Added source-ownership metadata for separate GOLIATH OS and the experimental KRATT GOLIATH kernel component.
- Corrected the top-level workspace package identity while preserving the separate AURA browser app.
- Added explicit AURA and KRATT Console command names while retaining existing compatibility scripts.
- Added regression tests for divergent KRATT source identities, repository ownership and the distinction between GOLIATH OS and packages/goliath-kernel.

## Verification

The connector confirmed the source files and baseline SHAs before edits. Local npm execution was not available because the working container could not resolve github.com; `npm ci`, `npm test`, `npm run typecheck`, `npm run build` and `npm audit` are NOT_RUN locally. Exact-head CI must validate the new branch before this work package can be considered tested or complete.

## Remaining

- Review all source-map records and product owners.
- Compare the 44 divergent shared KRATT file paths semantically.
- Establish current Lovable, Netlify, Base44, Asana and Linear links.
- Reconcile AURA root/nested copies against the official AURA repository.
- Do not merge this branch automatically or promote either KRATT main as canonical without owner review.

Production, protected main branches, secrets, roles, hosting, external writes and production databases were not changed.
