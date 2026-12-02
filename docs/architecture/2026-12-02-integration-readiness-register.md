# Integration readiness register — 2026-12-02

## Status semantics

- `DISCOVERED`: provider or resource is catalogued; no identity is asserted.
- `AUTHENTICATED`: server-side credentials were resolved, but read access is not yet verified.
- `CONNECTED_UNVERIFIED`: account reference is configured; a successful probe is absent or stale.
- `VERIFIED_READ_ONLY`: a permitted read probe succeeded and durable evidence was recorded.
- `WRITE_PENDING_APPROVAL`: a particular write request awaits a request-bound approval.
- `WRITE_ENABLED`: server policy explicitly authorizes a narrowly scoped write.
- `DISABLED`, `BLOCKED`, `ERROR`, `UNKNOWN`: respectively disabled, policy-blocked, failed, or unverified state.

A connector that can be read by this ChatGPT session is not automatically authenticated inside the KRATT server runtime. Every state below refers to the application/runtime integration, not the presence of a separate ChatGPT connector.

| Provider | Runtime authentication | Runtime read | Runtime write | Evidence / limitation |
|---|---|---|---|---|
| GitHub | UNKNOWN | NOT_RUN | BLOCKED | ChatGPT repository reads available; no KRATT credential broker wired |
| GitLab | UNKNOWN | NOT_RUN | BLOCKED | ChatGPT project/branch/job reads available; no KRATT server probe |
| Lovable | UNKNOWN | NOT_RUN | BLOCKED | Project read confirms published app and GitLab SHA alignment; no isolated Lovable provider adapter |
| Netlify | UNKNOWN | NOT_RUN | BLOCKED | Site/deploy reads available; latest deploy upload-triggered with no source commit binding |
| Supabase | UNKNOWN | NOT_RUN | BLOCKED | Lovable reports database enabled; schema/RLS/tenant tests not run |
| Base44 | ERROR | NOT_RUN | BLOCKED | Current Integration Hub build status reports an app build error; not used as authorization engine |
| Asana | UNKNOWN | NOT_RUN | BLOCKED | Existing tracking project located; no KRATT runtime adapter/probe |
| Linear | UNKNOWN | NOT_RUN | BLOCKED | Existing tracking project located; no KRATT runtime adapter/probe |
| Slack | UNKNOWN | NOT_RUN | BLOCKED | No runtime adapter/probe; no message sent |

## Implemented adapter scope

The new server module declares read-only HTTP operations for:
- GitHub: identity, repository metadata, branches, workflow runs.
- GitLab: identity, project metadata, branches, opened merge requests.
- Netlify: identity, site metadata, deploy listings.

All adapters have empty write capabilities and deny `proposeWrite` and `executeWrite`. The new provider tests use mocked credentials, fetch responses, authorization and persistence ports. Those tests do not prove live provider connectivity.

## Required to promote a provider to VERIFIED_READ_ONLY

1. Server-owned credential resolver with opaque credential reference.
2. Authenticated principal and tenant-derived account binding.
3. Server policy decision with exact provider, operation, target, task ID and fingerprint.
4. Current outbox lease and non-cancelled task verified against PostgreSQL.
5. Successful fixed GET endpoint and bounded response.
6. Durable read-evidence and response-result persistence.
7. Successful identity probe recorded with evidence reference and timestamp.
8. Operational owner and revocation procedure.

No provider is promoted to VERIFIED_READ_ONLY by this register alone.
