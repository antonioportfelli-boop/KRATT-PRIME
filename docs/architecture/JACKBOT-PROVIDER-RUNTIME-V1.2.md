# JACKBOT provider runtime v1.2

## What this adds

JACKBOT v1.2 adds a durable coordinator around the v1.1 integration fabric. It performs host-provided connection probes, activates bindings only after read-only evidence is verified, polls each activated binding, validates metadata-only event batches, delivers events through a host-owned sink, verifies returned delivery evidence, and advances cursors only after the batch is fully acknowledged.

The runtime is deliberately not a second provider adapter, credential store, policy engine, or outbox. It composes the existing KRATT contracts.

## Host contracts

The runtime requires:

- the opened v1.1 fabric (open, snapshot, probe, activateBinding, recordDelivery);
- a durable append-only store implementing open, readAll and put (PrimeStore is supported);
- pollBinding, which must obtain data through the existing request-bound KRATT READ path and return only normalized event metadata;
- deliverySink.publish, which forwards a normalized event to the host-owned integration event bus / STEEL acknowledgement boundary and returns a durable receipt reference;
- verifyDeliveryEvidence, an independent trusted verifier for that receipt.

The provider host should reuse createReadOnlyHttpProviderAdapters and registerGovernedReadOnlyHttpAdapters. Provider reads must continue to pass through the existing outbox lease, intent verification, principal/provider binding, request-bound authorization, credential resolver, rate limiter, fixed HTTPS GET policy, response bounds, evidence store and result store.

A polling callback must not call arbitrary URLs, accept caller-selected HTTP methods, bypass the outbox, or pass provider response bodies into JACKBOT. The runtime accepts only the exact normalized event envelope defined in jackbot-runtime.mjs.

## Delivery and recovery

- Delivery is at-least-once.
- A stable idempotency key is derived from the binding ID and provider event ID.
- An ACK is recorded only after the host receipt passes the independent verifier.
- Attempt counters and cursors are appended to the runtime store.
- A failed or unverified delivery does not advance the binding cursor; the next poll replays the same page.
- Previously ACKed event IDs are not published again after restart.
- The source payload is not stored. Only event ID/type, correlation ID, timestamps, digest and evidence references are accepted.
- The runtime uses a single-flight guard so overlapping timer/manual runs cannot run concurrently.

## Local console

When a host constructs the runtime and injects it into createLocalServer({ jackbotRuntime }), the loopback console exposes:

- GET /api/jackbot/runtime
- POST /api/jackbot/runtime/run
- POST /api/jackbot/runtime/start
- POST /api/jackbot/runtime/stop

The default local CLI deliberately does not construct provider credentials, a polling host or a delivery sink. It reports NOT_CONFIGURED until those trusted services are injected. Do not infer provider connectivity from the ChatGPT GitHub/GitLab connector session; those credentials are not copied into the local KRATT process.

## Authority boundary

- External provider operations are GET-only and READ-only.
- No provider write capability is added.
- STEEL acknowledgement is a delivery receipt, not permission to mutate a source repository.
- No production deployment, webhook, secret, role, credential rotation or main-branch write is performed by this change.
- PrimeStore hash-chain integrity is not encryption, backup, or remote replication.
