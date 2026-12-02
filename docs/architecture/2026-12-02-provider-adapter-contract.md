# Provider adapter contract — 2026-12-02

## Adapter package

Source: `packages/kratt-orchestrator/src/adapters/read-only-http-adapters.mjs`

Factory: `createReadOnlyHttpProviderAdapters(dependencies)`

The factory creates explicit `github`, `gitlab` and `netlify` adapters and returns an immutable provider map. The adapters are designed for the existing `createOutboxWorker({ store, adapters, workerId, actorId })` port.

## Adapter surface

Each adapter exposes:
- `describe()`: provider identity, display name, adapter version and READ_ONLY mode.
- `health({ principalRef })`: server integration status and evidence metadata; unavailable state is UNKNOWN.
- `capabilities()`: supported read operation IDs and an empty write list.
- `verifyReadAccess(input)`: permits only the provider's identity read probe.
- `read(input)` / `dispatch(input)`: validate and execute one declared read operation.
- `proposeWrite()` and `executeWrite()`: return BLOCKED / READ_ONLY_ADAPTER.
- `revoke()`: returns BLOCKED until a governed credential-store revocation contract exists.

## Required trusted dependencies

| Dependency | Contract |
|---|---|
| `verifyOutboxIntent` | Confirm the current outbox row, lease owner/token, provider, principal, exact operation, target, task digest, idempotency key and cancellation state |
| `authorizeRead` | Return a server-derived decision bound to principal/provider/account/operation/target/request ID/fingerprint and required scopes |
| `credentialResolver` | Resolve an opaque account/credential reference and access token on the server |
| `rateLimiter` | Enforce provider/account/principal/operation-specific budget |
| `evidenceStore` | Idempotently persist read evidence and return an opaque evidence reference |
| `resultStore` | Idempotently persist provider response data and return an opaque result reference |
| `integrationStore` | Read runtime state and persist successful identity probe metadata |
| `fetchImpl` | Optional injectable fetch implementation; production default is the server fetch runtime |
| `now` | Trusted clock supplied by the host |

The current PostgreSQL store adds `verifyOutboxIntent`; bind it into the provider factory as a server-owned dependency. The authorization callback must use the current principal and policy data, not values trusted from the task payload alone.

## Declared read operations

| Provider | Operation IDs | Fixed origin |
|---|---|---|
| GitHub | `github.identity.read`, `github.repository.read`, `github.branches.read`, `github.workflow-runs.read` | `https://api.github.com` |
| GitLab | `gitlab.identity.read`, `gitlab.project.read`, `gitlab.branches.read`, `gitlab.merge-requests.read` | `https://gitlab.com/api/v4` |
| Netlify | `netlify.identity.read`, `netlify.site.read`, `netlify.deploys.read` | `https://api.netlify.com/api/v1` |

No Lovable, Supabase, Base44, Asana, Linear or Slack runtime adapter is asserted by this branch. Their server API/credential contracts and tenant boundaries must be verified before implementation.

## Transport controls

- HTTP GET only; no client-selected URL or method.
- Redirects rejected.
- Fixed HTTPS host allowlist embedded in adapter definitions.
- Per-request abort timeout between 50 and 30,000 ms.
- Response size limit between 1 KiB and 5 MB; default 1 MiB.
- 429 and 5xx/timeouts/network errors use normalized retry codes.
- 401/403 and malformed/oversized responses fail without exposing provider response text.
- Rate limiter, authorization and lease verification execute before token resolution and network access.
- Evidence and result persistence must both succeed before a completed receipt is returned.
- External error text and access tokens are never written to telemetry or audit.

## Execution status

Adapter tests use mocked fetch, credentials, authorization and persistence. They verify the contract and negative paths, but do not represent live provider connectivity. Runtime credentials and production composition are not currently connected.
