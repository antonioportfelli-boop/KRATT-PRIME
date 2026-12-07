# OpenAI Responses integration: phase 1 (policy blocked)

Baseline: `f7177fa0ccffa0da7dbb66ad8da9c2b4ccecc146`. This change adds a pure request/response contract and the existing shared provider capability inventory entry. It does not activate a provider, authorize transmission, resolve credentials, reserve money or implement a second execution engine.

Official API: https://developers.openai.com/api/reference/resources/responses/methods/create
Storage behavior: https://developers.openai.com/api/docs/guides/migrate-to-responses

## Cross-system integration boundary

GOLIATH OS -> PROMETHEUS -> KRATT TaskEnvelope/outbox -> CERBERUS admission -> PANDORA durable reservation -> host-owned OpenAI POST adapter -> TÖEPÄRA evidence -> JACKBOT existing ledger -> GOLIATH receipt. This is a target composition, not a verified connection. No direct UI or agent API calls.

- Use the existing GET-only boundary unchanged. Inference is billable POST, never READ.
- Only a separately reviewed, fixed-origin inference policy may admit POST. Bind current principal, task digest, outbox lease, model, input classification, exact endpoint, budget reservation and one attempt.
- Resolve `OPENAI_API_KEY` only from a server secret store after admission. Never put it in a TaskEnvelope, PrimeStore, output, log, frontend, repository or CI fixture. A key does not grant application authority.
- Set `store: false`; this is not a promise of zero retention. Classify data before transmission.
- Reserve maximum authorized spend against trusted current model pricing, including input and output tokens. Output limits alone are not monetary limits. Use bounded response streaming, timeout, redirect rejection, sanitized errors and concurrency/rate limits in the future host transport.
- On ambiguous timeout or uncertain commit, hold the reservation and reconcile; never automatically repeat a potentially billed POST. Persist idempotency and evidence in existing storage. Treat model output as untrusted data.
- TÖEPÄRA must verify request and response digest, identity, usage, policy decision, evidence persistence and provenance before a completed receipt. Model text is not authority.
- Exact response model comparison deliberately requires a pinned model identity; aliases require an explicit trusted alias-to-revision mapping before use.
- No live requests, secrets, production deployment or integration-test result are asserted by this change.

## Test

`node --test packages/kratt-orchestrator/test/openai-responses-contract.test.mjs`

The existing repository-wide test glob includes this test. Test fixtures never contact a provider.

## Phase 2 — host-owned inference adapter (opt-in source implementation)

`createGovernedOpenAIInferenceAdapter` in `packages/kratt-orchestrator/src/adapters/openai-governed-inference.mjs` implements the existing outbox worker dispatch shape. It is not registered in the current production composition, and the GET-only registry stays blocked. The new POST boundary defaults disabled and requires all trusted host ports. No global fetch or secret access is performed when disabled.

| Port | Required host responsibility |
|---|---|
| verifyOutboxIntent | Existing PostgreSQL outbox lease/task verifier, with recheck before POST and outcome |
| loadInput | Principal-bound authorized input retrieval; task constraint inputDigest binds the complete serialized request |
| authorizeInference | CERBERUS/PROMETHEUS host decision bound to exact task, request, principal and provider account; enforce classification, rate and policy |
| reserveAndClaim | PANDORA durable worst-case monetary reservation plus permanent single-attempt fence, atomic under current lease; never regrant after timeout/crash |
| resolveCredential | Server-side account-bound OPENAI_API_KEY resolution after reservation; no prompt or credential persistence |
| commitVerifiedOutcome | Existing durable result/evidence storage, PANDORA usage settlement and TÖEPÄRA verification; return a bound digest only after completion |
| markUncertain | Hold the reservation and reconcile by idempotency key; never automatically resend |

The host must implement these ports against its actual canonical durable stores before setting enabled=true. A mock host is not PANDORA or CERBERUS integration evidence. The outbox worker can retry after a crash, but a correctly implemented permanent attempt fence denies another POST. The current generic outbox audit stores status/code, not the inference receipt digest; the host must retain the bound receipt independently in its existing evidence store. No new database or alternative ledger is created. Production lease duration must exceed the network deadline plus host processing margin. Host ports must enforce their own deadlines and transactional semantics. Failure after claim is conservatively uncertain, including pre-network credential failure. Do not equate transport timeouts with an absence of charges.

Tests use an injected mock fetch and mock trusted ports. They exercise success, denial, replay, concurrency, evidence failure and response bounds, not actual external authorization or durable storage.

## Ambiguous reservation responses

The adapter treats the call to `reserveAndClaim` as a point of uncertainty. If the call throws after the database commits, or returns an unknown/malformed result, the adapter records a reconciliation request and does not resolve a credential or send a POST. The durable host implementation must make the task/idempotency claim permanent and unique: a repeated claim after a lost response must return `REPLAY` (or an explicit denial), never a second `CLAIMED` result. `markUncertain` must hold any reservation until an operator or trusted reconciler resolves the outcome. A local mock test cannot establish these database guarantees.

Focused deterministic contract check:

```sh
node --test packages/kratt-orchestrator/test/openai-responses-contract.test.mjs packages/kratt-orchestrator/test/openai-governed-inference.test.mjs
```

The repository CI additionally runs the full KRATT core and orchestration test globs, typecheck and build on Node 22.
