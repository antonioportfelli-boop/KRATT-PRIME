# Branch reconciliation report

Date: 2026-11-29
No branch was merged or force-updated.

## Primary repair branch

repair/main-package-manifest-2026-11-29 was eight commits ahead at the runtime-code verification head; after the evidence/workflow-controls commit below, the active branch was eleven commits ahead at the latest code-verification head and zero behind. Its merge base is main SHA 2bb65273b3fd8603fc13fb7e3795a02548c53a46. The verified runtime-code head is 4237e5e3bb71c018338b8e6caaaad7ede1933bc7; the current evidence/configuration head is 9a4d0b0c69f1bfeee78ef0769eb0ff38d04d27dd. Draft PR #73 remains open against main.

## Existing branch graph

| Head | Comparison base | Ahead | Behind | State |
|---|---|---:|---:|---|
| feature/forge-control-desk-wave5-2026-11-28 | main | 0 | 103 | Behind |
| repair/org-kratt-ci-contract-2026-11-27 | main | 381 | 113 | Diverged |
| integration/org-main-evidence-reconciliation-2026-11-29 | main | 397 | 113 | Diverged |
| feature/wave12-bounded-outbox-throughput-2026-11-27 | feature/wp-04-adapter-contract-foundation-2026-11-27 | 29 | 70 | Diverged |
| feature/wave2-runtime-reconciliation-2026-11-26 | main | 175 | 55 | Diverged |
| feature/phase11-wave10-reconciled-2026-11-23 | feature/wave10-observatory-hardening-remediation-v1 | 65 | 0 | Ahead |
| feature/wave1-10-observatory-http-integration-2026-11-20 | feature/wave10-observatory-hardening-remediation-v1 | 17 | 4 | Diverged |
| feature/phase10-runtime-observatory-v1 | main | 128 | 113 | Diverged |

These are ancestry comparisons, not mergeability approvals. Large/divergent branches were not merged wholesale. The Forge Wave 5 branch is 103 commits behind main and has no ahead commits in the compared history; it is not a suitable integration base without renewed audit.

## Open pull requests preserved

PRs #12, #36, #38, #41, #46, #58, #67 and #73 remained open. No draft was deleted or merged. PR #73 is the active repair candidate; the other PRs retain their own bases and heads and require per-file compatibility, test and dependency review before integration.

GitHub branch-protection requirements could not be read through the available connection (API returned 403). Existing check names and workflow triggers were therefore preserved.
