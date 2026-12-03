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
- a stable principalRef and workerId;
- providerDependencies: credentialResolver, authorizeRead, rateLimiter, evidenceStore, resultStore (with getReadResult), integrationStore, now;
- the existing trusted adapter evidence factory/verifier pair;
- verifyProviderIdentity, a trusted provider-specific identity binding check that compares the authenticated `/user` read result to the expected account/namespace;
- the configured STEEL endpoint and shared HMAC secret.

The host overrides verifyOutboxIntent with the actual PostgreSQL store verifier and leases reserved reads by exact outbox ID. No bulk claim can capture an unrelated task.

```js
import { PrimeStore } from "../../kratt-core/src/prime-store.mjs";
import { createJackbotPostgresProviderHost } from "./jackbot-provider-host.mjs";
import { createLocalServer } from "./local-server.mjs";

const host = createJackbotPostgresProviderHost({
  pool,
  fabricStore: new PrimeStore({ path: process.env.KRATT_JACKBOT_FABRIC_STORE_PATH }),
  runtimeStore: new PrimeStore({ path: process.env.KRATT_JACKBOT_RUNTIME_STORE_PATH }),
  principalRef: process.env.KRATT_JACKBOT_PRINCIPAL,
  workerId: process.env.KRATT_JACKBOT_WORKER_ID,
  providerDependencies,
  createVerificationEvidence,
  verifyAdapterEvidence,
  verifyReadEvidence,
  verifyProviderIdentity,
  steelEndpoint: process.env.KRATT_JACKBOT_STEEL_ENDPOINT,
  steelSharedSecret: process.env.KRATT_JACKBOT_SHARED_SECRET,
});

const app = createLocalServer({
  orchestrator: host.orchestrator,
  jackbotFabric: host.fabric,
  jackbotRuntime: host.runtime,
});
await app.listen();
await host.start();
```

Use separate, private journal paths for fabric and runtime stores. The shared orchestrator makes the local JACKBOT observer subscribe to the same event journal as the provider bridge. Call `await host.stop()` and `await app.close()` during controlled shutdown. The local console binds to loopback only.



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

### Nitro route template

The STEEL repository currently configures Nitro with \`serverDir: "./server"\`. After the STEEL repository accepts a feature-branch write, copy the transport module to \`server/lib/steel-jackbot-transport.mjs\`, then add \`server/api/kratt/jackbot.post.ts\`:

\`\`\`ts
import {
  defineEventHandler,
  getRequestURL,
  readRawBody,
  setHeader,
  setResponseStatus,
} from "h3";
import { getSql } from "../../../src/lib/db";
import {
  createSqlSteelJackbotInboxStore,
  createSteelJackbotReceiver,
} from "../../lib/steel-jackbot-transport.mjs";

let receiverPromise: Promise<ReturnType<typeof createSteelJackbotReceiver>> | null = null;

async function getReceiver() {
  receiverPromise ??= (async () => {
    const secret = process.env.STEEL_KRATT_JACKBOT_SHARED_SECRET;
    if (!secret) throw new Error("STEEL_KRATT_JACKBOT_SHARED_SECRET_REQUIRED");
    const sql = await getSql();
    return createSteelJackbotReceiver({
      store: createSqlSteelJackbotInboxStore(sql),
      secret,
    });
  })();
  return receiverPromise;
}

export default defineEventHandler(async (event) => {
  const headers = new Headers();
  for (const [name, value] of Object.entries(event.node.req.headers)) {
    if (typeof value === "string") headers.set(name, value);
    else if (Array.isArray(value)) for (const item of value) headers.append(name, item);
  }

  const rawBody = await readRawBody(event);
  const request = new Request(getRequestURL(event), {
    method: event.method ?? "POST",
    headers,
    ...(rawBody === undefined ? {} : { body: rawBody }),
  });

  const response = await (await getReceiver()).handle(request);
  setResponseStatus(event, response.status);
  response.headers.forEach((value, name) => setHeader(event, name, value));
  return await response.json();
});
\`\`\`

This is an installation template, not a claim that the route or inbox table is already present in STEEL. Install the SQL migration first, copy the transport file into STEEL's server-only directory, add the route, configure the shared secret in both runtime secret stores, and then test the signed handshake in a non-production environment.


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
