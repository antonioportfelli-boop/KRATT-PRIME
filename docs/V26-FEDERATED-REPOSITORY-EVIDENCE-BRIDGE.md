# V26 — federated repository evidence bridge

## Purpose

This phase connects the KRATT PRIME GitHub candidate and GOLIATH OS GitLab candidate through one deterministic, read-only evidence contract. It does not merge the repositories, mirror every source file between projects or treat a configured target as proof of provider authentication. Source histories remain independently authoritative.

## Immutable source pins

| Provider | Repository ID | Repository | Protected main baseline | Candidate |
|---|---:|---|---|---|
| GitHub | \`1440426380\` | \`antonioportfelli-boop/KRATT-PRIME\` | \`8c4eb1e12a714dfaddcd78401116675842c8f9a9\` | PR #201, \`238dc1cbe004379101243e579932d6b5728037c7\` |
| GitLab | \`86121543\` | \`goliath-os1/goliath-os\` | \`5a31451ce0a2257164cea234b17731a0e8c2ec84\` | MR !36, \`bc3951e11a62effe1d17d09c76de50a996a2a252\` |

GitLab MR !36 is stacked on the V25.5 trust-gateway candidate branch. The current head pipeline is blocked before runner execution with \`ci_quota_exceeded\`; the bridge preserves that state as \`CI_BLOCKED\`, never as a successful test.

## Runtime design

\`createFederatedRepositoryBridge\` receives host-owned \`readCandidate(pin)\` adapters for GitHub and GitLab and a separate \`verifyObservation\` callback. The bridge validates the provider, numeric repository/project ID, canonical path, protected-main SHA, PR/MR identity, source branch/head SHA, target branch/base SHA, pipeline ID and pipeline SHA. Pipeline evidence for another commit is rejected.

The provider adapters accept read methods only. They expose no push, merge, issue update, pipeline trigger, deployment or secret-management method. A receipt is persisted only after the independent host verifier returns \`true\`. The bridge stores a canonical JSON SHA-256 digest and a sanitized metadata-only observation. Secret-like fields are rejected recursively.

State is stored through the append-only \`PrimeStore\` journal. Duplicate observations are content-addressed and idempotent. Persisted observations are revalidated for schema and digest on restore; their historical timestamp is preserved rather than made artificially fresh.

## GOLIATH PostgreSQL registry trust boundary

The optional \`createGoliathFederationRegistryWriter({ pool })\` writes through parameterized calls to the GOLIATH SECURITY DEFINER registration functions. Its pool must be operator-injected and pass the TLS / PostgreSQL 17 / restricted \`goliath_trust_gateway\` session checks. The KRATT bridge does not create database users, passwords, memberships or policies.

GitHub is intentionally \`PINNED_UNVERIFIED\` until a separate GitHub OIDC issuer/audience/claim adapter is accepted. Its detailed Actions run/job receipt remains in the local PrimeStore, while the GOLIATH SQL registry receives \`pipeline_status=NOT_OBSERVED\` with empty pipeline/job IDs for GitHub. A readable GitHub Actions run must not be promoted to authenticated provider evidence.

GitLab pipeline/job metadata can be recorded with \`PROVIDER_VERIFIED\` only when the independent verifier returns an unrevoked GitLab identity assertion ID bound to that exact pipeline, job and candidate SHA. For this GOLIATH candidate, the bound job is specifically \\`wp05_v256_live_oidc_identity\\`, because that is the job that receives the GitLab OIDC token. The PostgreSQL validation job is a separate CI signal and must never be substituted as the OIDC assertion's job identity. When the designated OIDC job is absent, the adapter emits \\`NOT_OBSERVED\\` with null pipeline/job identity rather than binding evidence to another job. Without the optional writer, no remote PostgreSQL write is attempted.

## Local API

- \`GET /api/jackbot/federation/v25.6\` returns the pinned identities, latest receipts, health summary and governance invariants.
- \`POST /api/jackbot/federation/v25.6/reconcile\` calls only host-injected read adapters. It is protected by the existing \`authorizeRuntimeControl\` hook with action \`federation-reconcile\`.

The default local startup has no provider adapters and reports \`UNCONFIGURED\`. No observation is promoted without a trusted provider host and independent verifier.

## Acceptance

- Exact GitHub PR #201 head and GitLab MR !36 head observed from their respective providers.
- GitHub Actions and GitLab pipeline evidence bound to each exact candidate SHA.
- Provider authentication independently verified by the host verifier.
- Exact receipt persisted and restored from PrimeStore.
- Protected-main SHAs remain unchanged.
- Independent security review and human acceptance.

## Governance

\`externalWrites=false\`, \`runtimeAuthority=NONE\`, \`productionAdmission=DENY\`. The bridge never mutates protected \`main\`, merges a PR/MR, deploys or provisions production credentials. V25.6's GitLab runner-quota block and V25.5 private-receipt replay remain open acceptance items.
