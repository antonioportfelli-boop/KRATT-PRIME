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
