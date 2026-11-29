# Recovery runbook

Date: 2026-11-29

## Before changing anything

1. Read the current repository, branch, commit and working-tree state.
2. Fetch remote refs and verify the target branch head.
3. Record the current SHA and open PRs/drafts.
4. Compare ancestry, ahead/behind counts and changed paths; do not infer mergeability from PR age or title.
5. Preserve all unmerged branches and evidence.

## Repair procedure

1. Reproduce the failure on the exact branch/SHA.
2. Identify the smallest source-level cause and a regression test.
3. Read the complete target file before editing.
4. Use a feature branch only; construct the commit from the exact expected parent.
5. Update the ref without force and fail if the expected head moved.
6. Run npm ci, npm test, npm run typecheck and npm run build.
7. Inspect GitHub Actions jobs and logs, not only the aggregate badge.
8. Record actual commands, exit status, test totals, CI run URL and timestamp.

## Stop conditions

Stop writes on permission errors, branch-head changes, missing approval, untrusted evidence, changed digest, unknown target scope or policy conflict. Do not switch repositories or identities to work around a 403. Do not force-push, delete branches, merge automatically or publish production.

## Recovery of this repair

The active candidate is repair/main-package-manifest-2026-11-29, draft PR #73. Main remains at 2bb65273b3fd8603fc13fb7e3795a02548c53a46. Re-fetch both refs before any further operation. See reports/BRANCH-RECONCILIATION.md and reports/CI-EVIDENCE.md.
