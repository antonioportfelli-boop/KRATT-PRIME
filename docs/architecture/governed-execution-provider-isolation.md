# Governed execution: provider-scoped PostgreSQL claims

## Scope
This increment reuses the existing PostgreSQL outbox, worker, OpenAI inference fence and transactional host. It adds a host-owned claim partition, not a new execution authority or an external provider integration.

- W02 changes the generic claim default: protected OpenAI tasks are excluded. Other providers remain shared unless a trusted host selects one explicitly.
- A store configured with `claimProvider: "openai"` selects only that provider for both batch and single-ID claims, including expired leases. The SQL filter is parameterized and applied before row locking.
- The OpenAI host uses that partition and exposes `createWorker({workerId, maxAttempts, telemetry})`. Its actor and adapter are fixed by trusted host composition. Disabled hosts cannot create workers.
- The existing approval, lease, budget reservation, permanent attempt fence, settlement, evidence and reconciliation requirements are unchanged.
- The scope is a claim partition, not database row-level security. Do not give callers direct store or pool access; privileged host code must use the appropriate authority and scope. Do not share the inference host's scoped store with mixed-provider workers.

## Wiring
Server composition only: construct `createPostgresOpenAIInferenceHost` with the existing trusted transactional authorities and explicit opt-in. Create the worker from the host, not a task payload. The disabled default must stay in effect until external execution has explicit authorization. No credentials or paid API calls are needed for the test suite.

## Acceptance
The existing unit and PostgreSQL durability suites must pass on the exact review commit. The regression test checks a foreign pending row and a foreign expired lease remain unchanged, while a local fixture inference settles once and records its evidence. Test infrastructure uses a disposable PostgreSQL schema and local provider response fixtures; this is not live OpenAI or PANDORA integration evidence. Generic workers retain their ordinary non-OpenAI behavior; OpenAI is now excluded from their default claims. Production promotion requires separate host-authority review, configuration, operational evidence and approval.

## Out of scope
Generic multi-provider transport activation, PANDORA production accounting, external CERBERUS authorization, live provider credentials, deployment and cross-repository runtime claims. No release or live execution authority is granted by this change.
