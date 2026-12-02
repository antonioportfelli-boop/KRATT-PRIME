# CI recovery and release gates — 2026-12-02

## GitLab P0 — My Side Project

Branch: `feature/p0-ci-truth-gates-2026-12-02`  
MR: !49 (kept Draft)  
Protected main base: `48c1e41c1a84bdf5e4d575afc63e75fa7182eab8`

Original pipeline #403 failed `quality_baseline` with 27 substantive ESLint errors and 4,260 formatting warnings; `build_smoke` was skipped. The 27 errors were extracted from the full job trace and fixed at source without lowering lint rules, excluding files, disabling rules or allowing the quality job to fail.

Commits:
- `1ca497c6f88178e6acfc46a58c91c37ccd3645ce`: source-level lint fixes across 13 files.
- `f5f443f5d381e44ffa56fc6ea969a6d12fb3c46b`: selected-column row type corrections discovered by typecheck.
- `9bd06084de904d52ab7254e6e1f242e22d1e6447`: independent Prettier debt report job.

Pipeline #407 on `f5f443f...` passed all six jobs, including build smoke and evidence capsule. Pipeline #409 on `9bd06084...` completed with:
- `repo_governance`: PASS
- `kratt_unit`: PASS
- `contracts_unit`: PASS
- `quality_baseline`: PASS
- `build_smoke`: PASS
- `evidence_capsule`: PASS
- `format_debt_report`: FAIL, allow_failure=true

The formatting report measured 194 files as not matching Prettier. It is intentionally non-blocking and separate from ESLint correctness. No broad formatter was run.

## Release constraints

- MR !49 remains Draft and is not merged.
- GitLab main remains protected and unchanged.
- No production environment, database, DNS or Netlify configuration changed.
- A successful build is not a production deployment and does not establish full production readiness.
- Any promotion requires human review, exact current SHA, current CI, security verification and a separately approved release procedure.
