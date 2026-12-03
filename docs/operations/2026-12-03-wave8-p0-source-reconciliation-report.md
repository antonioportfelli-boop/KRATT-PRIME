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

## Exact-head verification update — 2026-12-03

After a first CI failure caused by a test referring to the first array element rather than the stable `goliath-kernel` component ID, the test was repaired using an explicit ID lookup. The current verified feature HEAD was `cbcc808d7aa47b57beb4eba45d35c70b3c6955b5`; all five visible workflows succeeded on that exact SHA:
- KRATT PRIME CI — success
- CI — success
- KRATT hardening checks — success
- Dependency security remediation preview — success
- KRATT performance integration benchmark — success

The root manifest and committed lockfile remain synchronized at the pre-remediation Vite manifest range. The CI-generated dependency preview artifact from run `47049273077` resolved Vite `8.4.1` and source-map-js `1.3.0`; npm audit metadata reported zero vulnerabilities across info, low, moderate, high and critical severities. The proposal artifact is not yet committed as package-lock.json. No locally reconstructed or manually fabricated lockfile was committed. WP-03 therefore remains `IMPLEMENTED_NOT_VERIFIED` pending exact artifact promotion and a fresh clean install/audit on the resulting commit.
