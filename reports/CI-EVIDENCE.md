# CI evidence — KRATT PRIME self-repair

Commit under test: 9a4d0b0c69f1bfeee78ef0769eb0ff38d04d27dd
Branch: repair/main-package-manifest-2026-11-29
Run time: 2026-11-29 08:26:03Z onward

| Workflow | Run | Result | Evidence |
|---|---:|---|---|
| KRATT PRIME CI | 46242577928 | PASS | https://github.com/antonioportfelli-boop/KRATT-PRIME/actions/runs/46242577928 |
| CI | 46242577930 | PASS | https://github.com/antonioportfelli-boop/KRATT-PRIME/actions/runs/46242577930 |
| KRATT hardening checks | 46242578001 | PASS | https://github.com/antonioportfelli-boop/KRATT-PRIME/actions/runs/46242578001 |
| Dependency security remediation preview | 46242577956 | PASS | https://github.com/antonioportfelli-boop/KRATT-PRIME/actions/runs/46242577956 |
| KRATT performance integration benchmark | 46242577983 | PASS | https://github.com/antonioportfelli-boop/KRATT-PRIME/actions/runs/46242577983 |

## Exact test and build evidence

- KRATT core contract tests: 367 tests, 367 passed, 0 failed.
- Main CI: npm ci installed 44 packages; all 367 tests, syntax checks, Node.js 22 typecheck and Vite build passed. Build used the repository lockfile's Vite 8.2.2.
- Hardening: npm ci, the 367-test suite, syntax checks, benchmark smoke and audit report capture passed.
- Dependency preview: its ephemeral patched dependency tree reported 0 vulnerabilities; 367 tests, typecheck and build passed with the proposed Vite 8.4.0 version. The proposed lockfile and audit evidence were uploaded as artifacts only.
- Performance: 4x4 end-to-end dispatch benchmark smoke matrix and JSON artifact upload passed.

## Limits and warnings

The dependency remediation workflow is a preview; the branch package-lock.json remains unchanged. No production database connection or migration was run. PostgreSQL coverage was contract/mock-pool based; live PostgreSQL integration was NOT RUN.

Some GitHub-hosted actions still emit a deprecation warning because their action runtime targets Node.js 20 and the runner forces Node.js 24. The project itself was configured/tested under Node.js 22. These warnings did not fail the runs.
