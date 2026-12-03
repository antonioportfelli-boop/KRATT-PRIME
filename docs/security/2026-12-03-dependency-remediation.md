# KRATT PRIME dependency remediation — 2026-12-03

**Status:** HIGH-RISK DEPENDENCIES CONFIRMED IN LOCKFILE — REMEDIATION PREVIEW GATE CORRECTED; DEPENDENCY FIX NOT YET VERIFIED  
**Branch:** feature/wave8-p0-dependency-security-2026-12-03  
**Baseline:** personal KRATT PRIME main `8d49c5c3bc79bb3c77539c15430aa0ec565c5006`

## Confirmed lockfile state

The currently inspected root package lock contains:

| Package | Locked version | Security disposition |
|---|---:|---|
| vite | 8.2.2 | Affected by GHSA-p4f5-76q4-ffq7; patched release floor is 8.2.5 |
| source-map-js | 1.2.1 | Affected by GHSA-68fv-2mgg-jv7q; patched release floor is 1.2.2 |

References:
- Vite advisory: https://github.com/advisories/GHSA-p4f5-76q4-ffq7
- source-map-js advisory: https://github.com/advisories/GHSA-68fv-2mgg-jv7q

The previous preview workflow selected Vite at `^8.2.4` and accepted `8.2.4`. That is not a sufficient gate for the newer Vite advisory. The workflow now selects `vite@^8.2.5` and requires a locked Vite version at least `8.2.5`. It continues to update the transitive `source-map-js` package and requires at least `1.2.2`.

## Workflow behavior

The existing `.github/workflows/npm-audit-preview.yml` is retained and corrected rather than replaced. It:
1. Installs the current lockfile with Node 22.
2. Updates the Vite manifest/lockfile range through npm.
3. Updates the transitive source-map-js lock entry through npm.
4. Runs a clean `npm ci` against the proposed lock.
5. captures `npm audit --json`.
6. Fails if Vite or source-map-js is below the patched floor, or if HIGH/CRITICAL audit findings remain.
7. Uploads the proposed package.json, package-lock.json and audit JSON as a short-lived artifact for review.

The artifact is a proposal and is not automatically committed or merged. A maintainer must inspect its complete dependency diff and test evidence before promoting the lockfile.

## Verification boundary

The container could not resolve github.com, so no local npm registry operation, clean install or audit was executed in this environment. The GitHub-hosted exact-head workflow is the next executable verification boundary. Until it completes and the artifact is reviewed:
- package.json/package-lock.json remain at the vulnerable observed baseline on main;
- the dependency remediation status is BLOCKED / IMPLEMENTED_NOT_VERIFIED;
- no HIGH/CRITICAL remediation claim is made.

No arbitrary dependency override, test suppression or audit suppression was introduced. No main branch or production artifact was modified.
