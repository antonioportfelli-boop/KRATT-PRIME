# Integration authorization model — 2026-12-02

## Default

`READ_ONLY` is the default. Missing or incomplete context is BLOCKED. An unknown provider, scope, operation, identity or integration state must not be interpreted as permission.

## Trust inputs

The execution host must derive, not accept from the client:
- authenticated principal and tenant;
- agent identity and effective delegated scopes;
- integration/account identity;
- integration state and credential reference;
- provider and operation policy;
- exact resource target;
- request/task ID and canonical task fingerprint;
- trusted clock and evidence provenance;
- active lease and cancellation state.

A client-supplied `isAdmin`, `verified`, `approved`, tenant ID, credential ref, write flag or provider endpoint cannot establish trust.

## Read authorization

Read adapter dispatch requires:
1. A valid KRATT task envelope.
2. Principal identity equal to task actor.
3. Provider/action/target exact match to a static adapter operation.
4. Canonical task digest and derived idempotency key match.
5. An active PostgreSQL outbox lease owned by the invoking worker.
6. No cancellation record for the task.
7. Server policy approval of the exact read operation, principal, account, target and required scopes.
8. Provider/account/principal rate-limit allowance.
9. Server credential resolution after the above checks.
10. Durable evidence and result persistence.

The PostgreSQL verifier returns false on database errors, mismatched row values, invalid payload, lost lease or cancelled task.

## Write authorization

The delivered GitHub/GitLab/Netlify HTTP adapters have no write scopes. Both write entrypoints explicitly return BLOCKED. Any future provider write requires the existing KRATT trusted runtime, a cryptographically verified request-bound approval, one-time nonce/replay storage, cancellation check, idempotent intent reservation, audit persistence and a dedicated write adapter contract. UI configuration cannot enable a write.

## State policy

`DISCOVERED`, `AUTHENTICATED` and `CONNECTED_UNVERIFIED` cannot perform reads. `UNKNOWN` and `BLOCKED` deny all execution. Only `VERIFIED_READ_ONLY` may perform a permitted read; `WRITE_ENABLED` is not attainable through this read-only adapter module. A successful identity probe may update verification only after durable evidence and result persistence.

## Audit and secret handling

- Persist request fingerprint, operation, provider, target, actor, outcome, correlation and evidence reference.
- Persist bounded normalized error codes, not raw provider error bodies.
- Never include access/refresh tokens, client secrets, Authorization headers or credential payloads in logs, results or screenshots.
- Audit persistence failure blocks privileged execution.
- Evidence store and result store operations must be idempotent on the stable operation idempotency key.
- PostgreSQL lease verification checks status, lease token, worker owner, expiration and cancellation before the network request.

## Residual controls requiring host composition

The repository adapter factory intentionally requires server-owned ports. It does not manufacture identity authentication, credential vault, provider scope grants, rate limiter, evidence schema or tenant policy. These must be implemented and integration-tested in the production server composition before any provider can be marked VERIFIED_READ_ONLY.
