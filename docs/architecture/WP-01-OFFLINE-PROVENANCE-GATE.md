# WP-01 — Offline source provenance gate

The pure `verifySourceProvenance(inventory, observation, policy)` adapter checks a separately collected GitHub observation against the source-of-truth registry. It performs no network calls, writes, provider activation, canonical promotion or release authorization. Its PASS is **offline consistency only**, not authentication, freshness, branch protection, full CI coverage or integration readiness.

## Input contract

- Registry: `reports/source-of-truth-inventory.json`, schema v1.
- Observation: schema `3xtrinity.github-provenance-observation.v1`; repository name, observed main SHA, normalized PR metadata, Actions run metadata (run ID, workflow name, HEAD SHA, event, completion, conclusion, repository, head repository and attempt).
- Trusted caller policy: explicit repository, required PR numbers, mapping of registry CI keys to required workflow names. The caller must provide this independently of untrusted registry or observation data. Current regression scope is PRs 110 and 111 and observed main; older work items are not attested.

The committed fixture was captured from GitHub GET branches/main, pulls/110, pulls/111 and actions/runs/{id} on 2026-12-09, independently of the register. It is a historical snapshot, not a signature or live provider proof. Refresh with authenticated read-only collection and review the policy/snapshot together when the inventory changes. Do not generate the observation from the registry itself.

## Verification

```sh
node --test packages/kratt-orchestrator/test/source-provenance-gate.test.mjs
````

The existing npm test glob automatically includes this file. A malformed/missing policy, missing/duplicate/reused evidence, wrong repository, stale SHA, wrong workflow/event, incomplete/failed run, mismatched receipt or canonical promotion yields DENY. No external service is called. Consumers must separately enforce authentication, freshness, required branch checks and independent review; never interpret PASS as permission to merge or deploy.
