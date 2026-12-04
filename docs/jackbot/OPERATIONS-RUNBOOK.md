# JACKBOT operational runbook

## Store layout

Use separate host-managed append-only journals for:
- integration fabric state;
- runtime cursors and retry counters;
- normalized event metadata;
- ecosystem graph nodes and relations;
- versioned reports.

Example local paths (illustrative only):
- ~/.kratt-prime/jackbot-fabric.journal
- ~/.kratt-prime/jackbot-runtime.journal
- ~/.kratt-prime/jackbot-events.journal
- ~/.kratt-prime/jackbot-graph.journal
- ~/.kratt-prime/jackbot-reports.journal

PrimeStore is an append-only, hash-chained local journal. It is not encrypted and has no remote synchronization. Production hosts must choose an encrypted/secured persistence layer, backup/restore policy, filesystem permissions and retention/archive mechanism before using it for sensitive operational history.

## Provider host prerequisites

createJackbotPostgresProviderHost requires all trust-bearing dependencies to be injected by a trusted host:
- PostgreSQL pool and the outbox/inbox schema;
- durable fabric and runtime stores;
- service principal reference and worker identity;
- credential resolver (secret values must never be placed in the fabric registry);
- request-bound read authorizer and provider-specific rate limiter;
- adapter-evidence verifier, read-evidence verifier and provider-identity verifier;
- read-result resolver;
- HMAC delivery endpoint and shared key held outside the repository;
- optional durable event-store implementation.

Missing dependencies must stop startup or leave the integration unverified. Never replace a missing verifier with a boolean supplied by the caller.

## Start and stop

1. Open the durable stores.
2. Construct the trusted provider host with read-only scopes and zero write capabilities.
3. Run the host readiness gate.
4. Start polling only if readiness returns ready.
5. Inspect source freshness, failed synchronizations, event acknowledgements and cursor positions.
6. On shutdown, stop polling and allow in-flight delivery to resolve before closing the database pool.
7. Verify the append-only store and report the exact code commit, provider evidence references and last successful sync.

The local console's direct CLI startup intentionally does not construct a provider host. It starts the loopback observer/fabric only and reports provider runtime NOT_CONFIGURED. Do not treat its process status as proof that external provider polling is active.

## Delivery and recovery

Delivery semantics are AT_LEAST_ONCE with idempotent event storage. A cursor advances only after all events in the batch have verified delivery acknowledgements. On a partial delivery:
- keep the prior cursor;
- retry the unresolved events using the same stable event identity;
- reconcile any unknown ACK outcome against the receiver's inbox;
- inspect quarantined events and provider evidence before replay;
- never manually advance a cursor to hide a failure.

STEEL ACK means the receiver durably accepted the event. It does not authorize a repository write or a KRATT action.

## Report generation

Build a snapshot from the currently verified sources, durable events, repository inventory, CI observations and requirement evidence. Generate JSON with createJackbotReportEngine, render Markdown with renderJackbotReportMarkdown, then save the versioned JSON report with createJackbotReportStore. Never overwrite historical report IDs. Reproducibility requires preserving the source evidence and analysis version alongside every report.

## Security

- Keep all external capabilities READ ONLY.
- Do not add unrestricted fetch URLs or command execution.
- Reject unknown source identities and stale/forged evidence.
- Keep raw provider responses in protected evidence/result storage.
- Expose only normalized metadata and redacted reports to ChatGPT.
- Do not activate a source until provider identity and read evidence are independently verified.
- Never let a report or recommendation authorize itself.


## Runtime control authorization

When injecting `jackbotProviderHost` into `createLocalServer`, also inject a trusted `authorizeRuntimeControl` function to enable the local `POST /api/jackbot/runtime/run`, `/start` and `/stop` routes. The function receives `{ action, method, pathname, headers }` and must return literal `true` for an approved action. A missing callback, a non-true result or a thrown exception returns HTTP 403 and does not invoke the runtime.

The authorization callback must validate an operator identity and bind its permission to the exact action. Do not accept a static placeholder token, an unverified browser flag, or a caller-provided identity string as proof. Provider-side READ authorization, provider identity verification, evidence verification and the zero-provider-write boundary remain separate requirements.
