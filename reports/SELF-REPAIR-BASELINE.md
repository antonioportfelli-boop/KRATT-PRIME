# KRATT PRIME self-repair baseline

Audit date: 2026-11-29
Primary repository: antonioportfelli-boop/KRATT-PRIME

## Starting source of truth

- main: 2bb65273b3fd8603fc13fb7e3795a02548c53a46
- Existing repair branch at audit start: repair/main-package-manifest-2026-11-29, SHA 3f51180c2a88ff23c2b57aa28821fa433eff6b58
- Existing draft PR: #73, base main, no merge performed.

## Scope inspected

Root package manifest and lockfile, TypeScript/Vite build, KRATT Core tests, authorization and trusted-context contracts, PostgreSQL outbox and snapshot stores, runtime and Wave 8 modules, workflow definitions, deployment configuration, local console, branch ancestry and open pull requests.

Secondary read-only audit: STEEL repository branch feat/kratt-dual-ai-wave444 at ad7b347d4c7f89140acd1c20137aecbe60fbc141. Netlify project kratt-fabric was inspected through its read-only project and deployment metadata.

## Baseline outcome

The repair PR candidate initially had a malformed/duplicated root manifest and failing source/test syntax. The first observed KRATT test result was 208/222 passing. A controlled repair was applied only to the existing feature branch. The final verified code head is 4237e5e3bb71c018338b8e6caaaad7ede1933bc7, eight commits ahead of main and zero behind it.

## Findings and severity

| ID | Severity | State | Finding |
|---|---|---|---|
| P0-BUILD-001 | P0 | Fixed / CI verified | Manifest and syntax/duplicate declaration blockers repaired. |
| P1-SEC-001 | P1 | Fixed / CI verified | Request-bound approval and trusted-context validation repaired fail-closed. |
| P1-OUTBOX-001 | P1 | Fixed / CI verified | Correlation propagation and lease expiry checks restored. |
| P1-BRANCH-001 | P1 | Blocked | Existing runtime/integration branches are materially divergent. |
| P1-NETLIFY-001 | P1 | Blocked | Published Netlify site has no commit/branch provenance and does not match the Vite root build profile. |
| P2-UI-001 | P2 | Partial | Operator console is local-only with synthetic sample records. |
| P2-INTEGRATION-001 | P2 | Partial | STEEL adapter exists; end-to-end cancellation and trace transport remain unverified. |
| P2-PROVIDER-001 | P2 | Blocked | No normalized OpenAI/xAI provider runtime was verified. |

Machine-readable inventory: reports/SELF-REPAIR-BASELINE.json.

This baseline is not a production-readiness attestation and does not authorize merge or deployment.
