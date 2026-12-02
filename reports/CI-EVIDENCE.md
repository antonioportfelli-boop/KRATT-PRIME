# CI evidence — KRATT PRIME self-repair

Commit under test: 037c1c539ed33dea8bedab2eb071503b6d97c2c5
Branch: repair/main-package-manifest-2026-11-29
Run time: 2026-11-29 08:28:12Z onward

| Workflow | Run | Result | Evidence |
|---|---:|---|---|
| KRATT PRIME CI | 46242744865 | PASS | https://github.com/antonioportfelli-boop/KRATT-PRIME/actions/runs/46242744865 |
| CI | 46242744862 | PASS | https://github.com/antonioportfelli-boop/KRATT-PRIME/actions/runs/46242744862 |
| KRATT hardening checks | 46242744842 | PASS | https://github.com/antonioportfelli-boop/KRATT-PRIME/actions/runs/46242744842 |
| Dependency security remediation preview | 46242744840 | PASS | https://github.com/antonioportfelli-boop/KRATT-PRIME/actions/runs/46242744840 |
| KRATT performance integration benchmark | 46242744854 | PASS | https://github.com/antonioportfelli-boop/KRATT-PRIME/actions/runs/46242744854 |

## Exact test and build evidence

- KRATT core contract tests: 367 tests, 367 passed, 0 failed.
- The signature-tampering regression test passed after its fixture was changed to flip the first base64url character deterministically. The runtime verifier was not weakened or changed in this follow-up.
- Main CI: Node.js 22, npm ci, typecheck and build passed.
- KRATT hardening: npm ci, the 367-test suite, syntax checks, benchmark smoke and audit report capture passed.
- Dependency preview: its ephemeral patched dependency tree reported 0 vulnerabilities; 367 tests, typecheck and build passed. The proposed Vite 8.4.0 dependency tree and updated lockfile were preview artifacts only.
- Performance: 4x4 end-to-end dispatch benchmark smoke matrix and JSON artifact upload passed.

## Limits and warnings

The dependency remediation workflow is a preview; the branch package-lock.json remains unchanged. No production database connection or migration was run. PostgreSQL coverage was contract/mock-pool based; live PostgreSQL integration was NOT RUN.

Some GitHub-hosted actions emitted a Node.js 20 deprecation warning because their action runtime is forced to Node.js 24. The project itself was configured and checked under Node.js 22. These warnings did not fail the runs.
