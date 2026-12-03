# GitLab runner credential hygiene — 2026-12-03

**Affected project:** `ARHIDEKT/my-side-project`  
**Status:** POTENTIAL METADATA EXPOSURE — OWNER ACTION PENDING  
**Scope:** current default-branch source scan and selected CI configuration files; not a full secret-history or runner audit

## Observation

A connected GitLab project metadata response included a runner credential field. The field value is intentionally not copied, rendered, stored, quoted or tested here. The observation is sufficient to treat this as a possible credential exposure until the project owner verifies the exact scope through GitLab's authorized settings surfaces.

No credential was used for a request, disclosed to repository source, added to a commit, rotated or revoked during this review.

## Non-disclosing checks completed

The following source files were read from the current project `main` branch:
- `.gitlab-ci.yml`
- `.gitignore`
- `.env.example`
- `scripts/3xtrinity-control.mjs`

No literal runner or GitLab access-token value was found in those inspected current file contents. The control script contains secret-detection regex patterns; these are scanner rules, not credentials.

GitLab project blob search on `main` returned zero matches for each of these exact patterns:
- `glpat-`
- `glrt-`
- `runners_token`
- `CI_RUNNER_TOKEN`
- `PRIVATE-TOKEN`
- `-----BEGIN PRIVATE KEY-----`

Searches were limited to current indexed blobs on `main`. They do not prove that all commit history, other branches/tags, pipeline logs, job artifacts, runner manager configuration, or project/group CI variable stores are clean.

## Not verified

- Whether the observed metadata field still contains a valid active credential.
- Runner token scope, last-use timestamp and associated runner.
- Project/group variables and masked/protected variable configuration.
- Job-token allowlist and token permissions.
- Runner executor isolation, privileged mode, host mounts and network access.
- Historical leaked values in all refs, logs and retained artifacts.
- Whether GitLab's secret-detection or push-protection controls are enabled.

The connected read-only capabilities in this review did not provide a safe non-disclosing credential validity check. The token was therefore not tested.

## Owner-controlled remediation

1. In GitLab project/group runner settings, identify the affected runner credential by metadata and associated runner without copying its value into chat, source or logs.
2. Confirm whether the runner is required and whether the value is still active.
3. Review runner scope, project association, executor isolation, protected-branch behavior, privileged mode, host mounts and network access.
4. Review CI variables and job-token permissions using GitLab's settings UI or an appropriately scoped owner credential.
5. Have the project owner decide whether to rotate/revoke the credential. Do not rotate until authorized; record the old credential as potentially exposed and verify the replacement through the runner's normal secure lifecycle.
6. Review all refs and historical pipeline artifacts/logs through GitLab's secret-detection capabilities. If a repository exposure is found, remove it from all affected refs where appropriate and use the authorized GitLab remediation procedure.
7. Preserve a redacted evidence record with project ID/path, affected runner identifier, timestamps, owner decision and verification outcome — never the secret value.

## Change boundary

No project settings, runner settings, variables, branch permissions, credentials, role assignments, protected branches, production systems or deployment settings were modified. No token rotation/revocation was performed.
