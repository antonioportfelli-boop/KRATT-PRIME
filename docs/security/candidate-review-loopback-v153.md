# Candidate admission review — loopback-only interface (V15.3)

## Purpose and non-authority

The existing `createCandidateAdmission(host).review(candidate, nonce)` operation
creates a human-review packet only after the candidate evidence, signed nonce,
and nonce ledger binding have been checked. It does not create an approval,
consume the nonce, admit the candidate, dispatch work, or grant runtime or
release authority.

The optional local HTTP seam is deliberately disabled unless both trusted
host adapters are injected into `createLocalServer`:

- `candidateReview.review(requestId)` resolves a pending request from a
  host-owned store and calls the existing admission review operation. The
  browser must not supply candidate JSON, nonce data, signatures, or approvals.
- `authorizeCandidateReview(context)` must return the literal boolean `true`.
  It is the host's responsibility to authenticate and authorize the human
  operator; loopback binding is an additional network boundary, not user
  authentication.

The route is `GET /api/omega/candidate-review/:requestId`. It accepts no body,
only GET, and only a loopback peer (`127.0.0.1`, `::1`, or IPv4-mapped
`::ffff:127.0.0.1`). If either adapter is absent, the endpoint returns 503.
Authorization errors return 403. Review packets that do not match the exact
schema and digest bindings return a generic 409 without echoing untrusted
content. The response is a strict projection; extra fields, including an
`approval`, are rejected rather than forwarded.

The endpoint also validates the HTTP `Host` authority and any supplied `Origin`
against explicit loopback hosts (`127.0.0.1`, `[::1]`, or `localhost`), and a
supplied Origin must match the request Host authority including its port. A
different localhost port is not treated as the same origin. This is required
because a loopback socket check alone does not prevent DNS rebinding.
Browser `Sec-Fetch-Site: cross-site` requests are denied. The operator
authorization adapter receives a frozen, allowlisted header projection
(`authorization`, `cookie`, `host`, `origin`, and Fetch Metadata) so it can
validate the actual local operator session and origin; forwarded-IP headers
are not trusted or passed through. GET bodies are rejected. At most four
trusted review lookups may run concurrently; excess requests receive HTTP 429
with a one-second retry hint.

## Read-only nonce observation

Candidate review uses `createPostgresNonceLedger(host).inspectBound(statement)`.
This method executes one primary-only `SELECT` against the existing
`sovereign_nonce` table and obtains the database clock in that same statement.
It verifies the complete signed nonce, tenant, nonce ID, stored binding,
`issued_ms` and `expires_ms`, and current ledger state. It does not begin a
transaction, lock a row, update an expired row, or otherwise mutate the
ledger. An expired but correctly bound nonce is reported as `EXPIRED`; an
unknown, revoked, consumed, issued-only, stale, or unavailable state cannot
produce a review packet.

This observation is not a reservation. A concurrent revocation or consume may
occur immediately after the SELECT. That is safe: the existing admission path
revalidates the current policy and nonce while holding its transactional locks
before any admission receipt is committed.

## Database and migration impact

No schema migration is required for this change. It reads columns already
provided by the existing `sovereign_nonce` contract (`tenant`, `nonce_id`,
`binding`, `issued_ms`, `expires_ms`, `state`). The proof-writer role
already requires SELECT access to the nonce table; preserve the current
least-privilege role grants and do not widen them to compensate for an
unavailable database. The admission transaction, journal, receipt tables, and
existing migration chain are unchanged.

## Host composition example

The host must resolve the request identifier from its own pending-request
store. This is an adapter contract, not a new database or a substitute for
operator authentication:

```js
const admission = createCandidateAdmission(trustedAdmissionHost);
const app = createLocalServer({
  candidateReview: {
    async review(requestId) {
      const pending = await trustedPendingRequestStore.findByRequestId(requestId);
      if (!pending || pending.requestId !== requestId) throw new Error('NOT_FOUND');
      return admission.review(pending.candidate, pending.nonce);
    },
  },
  authorizeCandidateReview: context => trustedOperatorSession.authorize(context),
});
```

Do not implement `trustedPendingRequestStore` by accepting candidate or nonce
values from the HTTP request. Do not return signing keys, provider credentials,
artifacts, independent witness private material, or an approval object. The
approval remains a separate human action and is not part of this GET route.

## Verification and remaining gates

The local suite covers disabled-by-default behavior, authorization denial,
loopback peer/Host/Origin checking, DNS-rebinding and cross-site denial,
GET-only semantics, bounded concurrent lookup, actual operator-header
projection, exact response projection, request-ID binding, malformed packets,
and a mocked primary-only SELECT with no write statements. The disposable
PostgreSQL 17 suite also creates a proof-writer identity with SELECT-only
privileges and confirms `inspectBound` observes both BOUND and expired rows
without changing nonce state; a direct UPDATE by that identity is denied.

This interface does not supply independently enrolled GENESIS/RÄSTIK witness
custody, hosted OIDC archive exchange, a genuine operator approval, a
post-merge FRAME/KRATT/GOLIATH source tuple, the 84/2 execution matrix, or any
candidate/runtime/release/production admission. Those gates remain closed.
