# 3XTRINITY ecosystem integration architecture — 2026-12-02

## Architectural boundaries

| Component | Owns | Does not own |
|---|---|---|
| KRATT PRIME | Task envelope, trusted policy, principal authentication, request-bound approvals, capability evaluation, durable intent/outbox, worker lifecycle and evidence | Customer portal UX or provider credentials in browser code |
| KRATT FABRIC / My Side Project | Customer-facing control plane, module navigation, operator workflows and display of server-returned integration states | Authorization truth, secrets, provider write credentials or cross-tenant access decisions |
| FRAME.9 | Runtime and module execution surface | Independent security authority |
| STEEL / AURA / GOLIATH OS / CERBERUS / PANDORA / TRINITY EDGE | Domain modules exposed through declared capabilities | Parallel connector registries or independent approval logic |
| Supabase | Application identity/data persistence as currently configured | Assumed RLS correctness without policy tests |
| Netlify | Hosted delivery output | Assumed Git source-of-truth without verified build binding |
| Base44 | Separate workflow/integration workbench | KRATT PRIME authorization engine |
| Asana / Linear | Program and engineering tracking | Runtime state or approval evidence |

## Existing KRATT implementation to reuse

The current inspected baseline already contains:
- `adapter-contract.mjs` — declarative contract schema and capability operation definitions.
- `integration-registry.mjs` — lifecycle vocabulary and request-bound operation gate.
- `integration-capability-registry.mjs` — effective-scope intersection, policy evaluation and redacted audit record.
- `async-trusted-runtime.mjs` — authenticated principal, trusted context/evidence, signed request-bound approval verification, canonical request digest and atomic intent reservation.
- `postgres-outbox-store.mjs` — atomic intent, nonce, cancellation, outbox and hash-chained audit operations; worker leases and results.
- `outbox-worker.mjs` — bounded worker execution with retry, lease fencing and telemetry.
- `local-server.mjs` — loopback-only local-development console; reports no external connections or writes.

The adapter implementation extends these mechanisms. It does not create a competing integration registry or a second persistence layer.

## Read execution path

1. Server authenticates the principal.
2. Task envelope is validated and canonicalized.
3. Trusted policy evaluates the exact provider, operation, target, evidence and effective scopes.
4. For writes, the existing request-bound signed approval path is required. The delivered provider adapter package contains no write implementation.
5. The command store atomically reserves idempotency, intent, outbox and audit.
6. Outbox worker claims a leased item.
7. Provider adapter rechecks the lease owner/token, task fingerprint, identity, provider, target and cancellation state in PostgreSQL.
8. Server-side policy port re-evaluates read authorization; rate limiter and credential broker provide server-owned scopes and credentials.
9. A fixed provider origin, fixed endpoint and HTTP GET are used. Redirects are denied; response bytes and timeout are bounded.
10. Read result and evidence are durably persisted before a completed response is returned.
11. An identity verification probe may update the integration's last-probe timestamp only after evidence and result persistence succeed.

## Provider boundaries

Provider URLs, HTTP methods, capabilities and required read scopes are static server code. Client task data cannot choose an arbitrary origin, verb, header or arbitrary endpoint. Tokens are resolved only after request and policy checks and are passed only to the provider authorization header. They are not included in result payloads, evidence records or normalized error messages.

## Customer control-plane implications

The UI must render integration states returned by the server, not local configuration flags. A provider without a real probe remains UNKNOWN or CONNECTED_UNVERIFIED. A read-only connector must show writes as blocked. Customer routes must be tenant-scoped by server identity and RLS, not by client-supplied tenant IDs.

The current Lovable customer project remains aligned to protected GitLab main. No UI writes or production releases were made in this implementation branch. UI wiring and Supabase RLS verification remain separate delivery work.
