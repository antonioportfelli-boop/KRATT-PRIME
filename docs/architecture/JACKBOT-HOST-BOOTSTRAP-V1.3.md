# JACKBOT host bootstrap + STEEL receipt ingress v1.3

## Architecture

This layer composes the existing components rather than creating another provider API or approval engine:

1. JACKBOT creates a narrowly-scoped READ task for a configured binding.
2. The PostgreSQL outbox stores the intent, then the new claim-by-ID operation leases only that exact outbox item (never an unrelated queue item).
3. The existing governed HTTP bridge runs the fixed provider GET adapter. The adapter checks the current outbox lease/intent, principal/provider binding, request-bound authorization, credential resolver, rate limit, response size, evidence store and result store. The bridge then verifies read evidence and records the orchestrator provenance event.
4. The host resolver retrieves the stored, digest-bound read result. JACKBOT converts only selected fields into an event envelope; raw provider payloads do not enter the JACKBOT journal or STEEL transport.
5. STEEL receives the metadata-only envelope at POST /api/kratt/jackbot over an HMAC-authenticated HTTPS request. The receiver persists a unique inbox row and returns an HMAC-signed durable receipt.
6. JACKBOT records ACKED only when the receipt signature matches the exact binding, event idempotency key and payload digest.

## Host construction

Use createJackbotPostgresProviderHost from packages/kratt-orchestrator/src/jackbot-provider-host.mjs. It requires:
- a PostgreSQL pool used by createPostgresOutboxStore;
- separate durable PrimeStore instances for the v1.1 fabric and the v1.2 runtime;
- a stable principalRef, actorId and workerId;
- providerDependencies: credentialResolver, authorizeRead, rateLimiter, evidenceStore, resultStore (with getReadResult), integrationStore, now;
- the existing trusted adapter evidence factory/verifier pair;
- verifyProviderIdentity, a trusted provider-specific identity binding check that compares the authenticated `/user` read result to the expected account/namespace;
- the configured STEEL endpoint and shared HMAC secret.

The host overrides verifyOutboxIntent with the actual PostgreSQL store verifier and leases reserved reads by exact outbox ID. No bulk claim can capture an unrelated task.

## Required provider READ operations

GitHub: identity, repository metadata, branches, pull requests and workflow runs.
GitLab: identity, project metadata, branches and merge requests.

All operations are fixed HTTPS GET requests. The new GitHub pull-request endpoint is GET /repos/{owner}/{repo}/pulls?state=all&per_page=30. No write operation is added.

The host probes each configured target and each capability before accepting read-only evidence. A binding cursor is a versioned base64url-encoded per-operation watermark. A failed provider read or failed delivery never advances it.

## STEEL receiver drop-in

The portable Request/Response receiver and SQL inbox adapter live in packages/kratt-orchestrator/src/integrations/steel-jackbot-transport.mjs:
- createSteelJackbotReceiver({store, secret}) handles the authenticated POST body.
- createSqlSteelJackbotInboxStore(sql) adapts STEEL's getSql() surface.
- createSteelJackbotDeliveryTransport({endpoint, secret}) is the KRATT sender and independent receipt verifier.

In STEEL, add a Nitro server route at server/api/kratt/jackbot.post.ts which imports the portable receiver, builds its store from getSql(), and forwards the incoming Web Request to receiver.handle(). The server route must not import this handler into client code. Apply docs/integrations/STEEL-JACKBOT-INBOX-POSTGRES.sql to the STEEL database before enabling the route.

## Configuration (names only; never commit values)

KRATT host:
- KRATT_JACKBOT_STEEL_ENDPOINT=https://<STEEL-host>/api/kratt/jackbot
- KRATT_JACKBOT_SHARED_SECRET=<at-least-32-random-bytes>
- KRATT_JACKBOT_PRINCIPAL=<configured KRATT service principal>
- KRATT_JACKBOT_WORKER_ID=<stable worker id>
- DATABASE_URL=<PostgreSQL connection string>
- KRATT_JACKBOT_FABRIC_STORE_PATH=<private local journal path>
- KRATT_JACKBOT_RUNTIME_STORE_PATH=<private local journal path>

STEEL:
- STEEL_KRATT_JACKBOT_SHARED_SECRET=<same secret as KRATT>
- DATABASE_URL=<STEEL PostgreSQL connection string>

Do not reuse a user password or provider token as the HMAC secret. Provision it through the deployment secret manager. Rotate it only through the approved credential process.

## Trust and deployment limits

- Request timestamp skew is capped; request HMAC covers the exact canonical body.
- Response HMAC binds issuedAt, evidenceRef, idempotencyKey and payloadDigest.
- The SQL inbox stores event metadata, digests and evidence refs, not provider payloads or tokens.
- Replay with the same idempotency key and same digest returns the same receipt; a key reused with different source/digest is rejected.
- This event ACK is not a STEEL ActionReceipt and does not grant repository write authority.
- No provider write, repository mutation, production deployment, webhook registration, secret creation or role change is performed by this PR.
- PrimeStore remains local append-only storage; it is not encryption, backup or remote replication.
