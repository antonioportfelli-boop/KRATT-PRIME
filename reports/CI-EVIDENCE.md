# CI evidence — KRATT PRIME self-repair

Commit under test: 4237e5e3bb71c018338b8e6caaaad7ede1933bc7
Branch: repair/main-package-manifest-2026-11-29
CI timestamps: 2026-11-29 08:19:42Z onward

| Workflow | Run | Result | Evidence |
|---|---:|---|---|
| KRATT PRIME CI | 46242067984 | PASS | https://github.com/antonioportfelli-boop/KRATT-PRIME/actions/runs/46242067984 |
| CI | 46242067942 | PASS | https://github.com/antonioportfelli-boop/KRATT-PRIME/actions/runs/46242067942 |
| KRATT hardening checks | 46242067970 | PASS | https://github.com/antonioportfelli-boop/KRATT-PRIME/actions/runs/46242067970 |
| Dependency security remediation preview | 46242067953 | PASS | https://github.com/antonioportfelli-boop/KRATT-PRIME/actions/runs/46242067953 |
| KRATT performance integration benchmark | 46242067944 | PASS | https://github.com/antonioportfelli-boop/KRATT-PRIME/actions/runs/46242067944 |

## Exact test and build evidence

- KRATT Core and orchestration contract suite: 367 tests, 367 passed, 0 failed.
- Root CI: installed 44 packages, audited 45, ran the full 367-test suite, TypeScript typecheck and Vite build successfully under Node.js 22.
- KRATT hardening: npm ci, contract tests, syntax checks, benchmark smoke and npm audit report capture passed.
- Dependency preview: proposed Vite 8.2.4 patch line and source-map-js 1.2.2 or newer were verified in an ephemeral proposed lockfile; npm audit reported 0 vulnerabilities for the proposed tree; tests, typecheck and build passed.
- Performance: the 4x4 end-to-end benchmark smoke matrix completed and uploaded JSON result artifacts.

## Limits and warnings

The dependency remediation workflow is a preview. It does not commit its proposed package-lock.json to this branch. The branch package-lock.json remains unchanged.

GitHub Actions emitted a Node.js 20 deprecation warning for some action runtimes that are being forced to Node.js 24. The project itself was configured and tested with Node.js 22. This warning did not fail the jobs.

PostgreSQL tests in the suite include contract/mock-pool coverage. A real PostgreSQL integration service was not configured in these workflows, so live DB behavior is NOT RUN.
