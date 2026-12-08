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
| resolveCredential | Server-side account-bound credential resolution after admission and before reservation |
| commitVerifiedOutcome | Existing durable result/evidence storage, PANDORA usage settlement and TÖEPÄRA verification; return a bound digest only after completion |
| markUncertain | Hold the reservation and reconcile by idempotency key; never automatically resend |

The host must implement these ports against its actual canonical durable stores before setting enabled=true. A mock host is not PANDORA or CERBERUS integration evidence. The outbox worker can retry after a crash, but a correctly implemented permanent attempt fence denies another POST. The Phase 3 PostgreSQL composition links the canonical evidence digest in the existing completion audit. No new database or alternative ledger is created. Production lease duration must exceed the network deadline plus host processing margin. Host ports must enforce their own deadlines and transactional semantics. A credential outage before claim leaves no monetary reservation. A failure after entry into the claim port may need reconciliation. Do not equate transport timeouts with an absence of charges.

Tests use an injected mock fetch and mock trusted ports. They exercise success, denial, replay, concurrency, evidence failure and response bounds, not actual external authorization or durable storage.

## Ambiguous reservation responses

The adapter treats the call to `reserveAndClaim` as a point of uncertainty. If the call throws after the database commits, or returns an unknown/malformed result, the adapter requests reconciliation without sending a POST. The durable host implementation must make the task/idempotency claim permanent and unique: a repeated claim after a lost response must return `REPLAY` (or an explicit denial), never a second `CLAIMED` result. `markUncertain` must hold any reservation until an operator or trusted reconciler resolves the outcome. A local mock test cannot establish these database guarantees.

Focused deterministic contract check:

```sh
node --test packages/kratt-orchestrator/test/openai-responses-contract.test.mjs packages/kratt-orchestrator/test/openai-governed-inference.test.mjs
```

The repository CI additionally runs the full KRATT core and orchestration test globs, typecheck and build on Node 22.

## Phase 3 PostgreSQL host

The server-side factory in `packages/kratt-orchestrator/src/host/openai-inference-postgres.mjs` returns an adapter and a store for the existing outbox worker. Install the pair together. Its default is disabled. No application route, environment flag or provider registry entry enables this factory. The worker actor is a trusted host setting.

The existing outbox row owns the permanent attempt UUID. The host generates the UUID before entering the reservation transaction. This transaction locks the task and active lease, rechecks the bound task and CERBERUS decision, then calls the budget authority and stamps the row. The request carries that UUID as `X-Client-Request-Id`. The host retains a bounded `x-request-id` when available, including on HTTP errors. Both values support investigation. Neither value authorizes another provider call. See the [OpenAI API request ID reference](https://developers.openai.com/api/reference/overview/#supplying-your-own-request-id-with-x-client-request-id).

The transport resolves the project credential only after admission. A lease check occurs both before and after the reservation. Definitive reservation denials use `DENIED` or `REPLAY`. A lost acknowledgement or malformed claim goes to reconciliation. A successful outcome writes settlement, evidence, the audit event, the outbox and the dispatch intent in one PostgreSQL transaction. A worker that loses the commit acknowledgement can recover the durable completion receipt. The receipt contains digests, references, usage, the pinned price reference, integer amounts and database time. Raw prompt, output and credential values are excluded from the receipt and audit.

### Authority contracts

Every transactional port below receives the **same PostgreSQL client** as its first argument. Implement it with canonical stores reachable inside that transaction. An HTTP call or a write through another pool cannot participate in rollback. A missing authority keeps the composition disabled.

| Port | Required behavior |
| --- | --- |
| `loadInput`, `authorizeInference`, `resolveCredential` | Load digest-bound input, classify it, admit the pinned model and return a positive safe-integer `inputTokenCeiling` from trusted accounting. Resolve the admitted project credential server-side. |
| `confirmAuthorization` | Check the current approval, account, model, principal, token limits and request digest under the claim transaction. |
| `reserveWorstCase` | Lock the budget account, check the model and pricing circuit breaker, pin the price snapshot and currency/tier, reserve worst-case input and output cost, and bind the reservation to the trace. Return `RESERVED` with both refs, or `DENIED`. |
| `quoteUsage`, `settleUsage` | Read the original reservation and pinned prices. Return actual and reserved integer microunits as decimal strings. Settle the exact approved amount once and release the difference. |
| `blockPricing`, `holdReservation` | Prevent new admissions for this pricing configuration on an overrun. Retain the entire existing hold on uncertain or anomalous outcomes. |
| `recordEvidence` | Verify provenance and output, then persist the supplied canonical evidence and result in authorized storage. Return its digest and the bound trace, reservation, request and response digests. |
| `appendEvent` | Append the supplied event to the existing JACKBOT authority or its canonical transactional outbox under the same transaction. |
| `authorizeReconciliation`, `resolveReconciliation` | Check operator authority, authenticate independent proof for this trace, and settle or release once. Persist evidence for the result and echo the proof, trace, reservation and request binding. A verified provider outcome also requires its response reference and digest. |

Amounts must share the pinned snapshot's currency and integer unit. The host rejects quotes from a different reservation or snapshot. An actual amount above the hold or usage above the input ceiling parks the item with `SETTLEMENT_ANOMALY`. The pricing authority owns any later decision to reopen admissions.

### Operator recovery

1. Inspect the fenced outbox row by trace UUID. Keep the original idempotency key, authorization, reservation reference and price snapshot together. A worker restart can park an expired claim with `inference_state='UNCERTAIN'` and generic queue status `DEAD`. Its dispatch intent stays open.
2. Trace the attempt using both request IDs when available. A timeout, process death, missing response header or missing local result leaves the billing outcome unknown.
3. An authenticated server-side operator calls `host.reconcile({outboxId, principalRef, proofRef})` with evidence from the owning authority. It can also recover an expired fenced item directly. A verified completion settles once. Verified absence releases the hold. A duplicate authorized proof returns the stored receipt. The original attempt fence stays in place in both cases.
4. Leave the item held when the owning authority cannot prove an outcome. Never route reconciliation to the transport adapter. Apply the reviewed migrations before configuring this host. The PostgreSQL driver must be present in the host runtime.

### Verification boundary

Run `npm ci` and `npm test` under Node 22. For the integration suite, provision an empty loopback PostgreSQL database named `kratt_inference_test`, set `KRATT_INFERENCE_TEST_DATABASE_URL` for that database, and run:

```sh
node --test packages/kratt-orchestrator/test/integration/openai-postgres.test.mjs
```

Each test creates and drops its own random schema. The tests execute the actual KRATT outbox migrations, worker, transactions and adapter. Budget, evidence, event, identity, reconciliation and provider implementations are local fixtures. The subprocess crash cases kill the worker before and after an independently recorded provider side effect. Production enablement still requires verified canonical authority bindings, cross-system transaction ownership and review.
