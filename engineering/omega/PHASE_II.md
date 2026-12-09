# OMEGA Phase II: governed local execution

**Status: PARTIAL.** This is a default-off local compute kernel, not a network
endpoint or a production control plane. #116's reviewed source is retained;
#115 is independent. Phase I CLI and journals are unchanged in format. V1
requests cannot be upgraded by inventing identity: rebuild a V2 task at the
trusted issuer, authorise its new canonical digest, and use a separate journal.

## Operator entry points

Create a new directory owned by the service running the CLI (mode 0700 on
Linux); use one dedicated PrimeStore file in it per account. Keep trusted
configuration and code outside caller-controlled paths. Use an audience
`omega-local:<accountId>` per journal, and prohibit cloning or running copies
of the same account/signer scope. Never run Phase I against this file.

Host configuration is strict JSON with:

- `accountId`, `capacityUnits` (cumulative local integer units, not money),
  `sourceCommit` (40 lowercase hex, operator-supplied provenance),
  `policyVersion`, `stop` (boolean).
- `trustedKeys`: list of issuer/keyId pairs with Ed25519 **public** SPKI PEM
  `publicKey`, a `principals` array and a `capabilities` array. For a DAG,
  authorise the composite ID **and** each invoked capability.
- `revokedKeys`: list of `issuer/keyId` strings. Key rotation is a new key ID
  and retiring/revoking the prior key. Separate the issuer's private key from
  the runtime and from the worktree. CLI configuration is a snapshot per
  process, not a live external revocation feed.

```sh
node scripts/omega-governed.mjs --capabilities
node scripts/omega-governed.mjs --describe TASK.json
node scripts/omega-governed.mjs --execute HOST.json PRIVATE_DIR/JOURNAL.jsonl TASK.json GRANT.json
node scripts/omega-governed.mjs --status HOST.json PRIVATE_DIR/JOURNAL.jsonl
node scripts/omega-governed.mjs --status-html HOST.json PRIVATE_DIR/JOURNAL.jsonl > OMEGA_AUDIT.html
node scripts/omega-governed.mjs --inspect HOST.json PRIVATE_DIR/JOURNAL.jsonl TASK.json FRESH_GRANT.json
node scripts/omega-governed.mjs --reconcile-projection HOST.json PRIVATE_DIR/JOURNAL.jsonl TASK.json FRESH_GRANT.json
node scripts/omega-governed.mjs --expire-unclaimed HOST.json PRIVATE_DIR/JOURNAL.jsonl
```

Wire fields: `schemaVersion` (2), `taskId`, `correlationId`, `causationId`
(nullable), `capabilityId`, `input`, `principalId`, `policyVersion`,
`resourceLimits.computeUnits`, `deadline` (integer epoch milliseconds),
`idempotencyKey`. `--describe` emits the exact digest bindings for an issuer.
Use `canonicalOmegaAuthorityPayload` (domain-separated canonical bytes)
with Ed25519; the wire signature is canonical unpadded base64url. The issuer
sets grant schema, issuer, key ID, audience, unique nonce, and canonical UTC
issue/expiry timestamps. Grants are valid for at most 5 minutes. See the
CLI integration test for an in-memory test key, not a deployment credential.

The runtime first verifies the signed service grant and real repository-local
KRATT policy, then validates resource headroom and makes a bounded JACKBOT
plan. It records the stable task/digest binding and consumed nonce together
with the reservation in one durable row. A separate durable claim fences the
single attempt; signature policy and deadline are checked again after claim.
The receipt, evidence digest, and charged units share one durable settlement
row. A digest-only JACKBOT event is linked to that row; the outbox intent is
implicitly the persisted settlement and reconstructable metadata. The
verified receipt is returned only after read-back of the event. Result
hashes and source pin are not independently signed attestations.

## Recovery contract

| Last proven point | Restart disposition |
| --- | --- |
| Before reservation | A fresh valid request can reserve; there is no debit. |
| Reservation durable, no claim | The original grant can continue before deadline on the same source/plan; operator expiry releases only expired unclaimed units. |
| Claim durable, no proven result | `RECOVERY_REQUIRED`. The units stay held and no computation is repeated. No automatic release or replay. |
| Settlement durable, no event | Same fresh original grant resumes event only. Later a still-valid, newly signed grant for the same task/principal can use explicit `--reconcile-projection`; it cannot reserve or compute. |
| Settlement and event durable | Same original valid grant replays the exact receipt (no extra rows); fresh grant for the same task/principal can inspect without writes after the original deadline. |
| Corrupt/changed journal or uncertain acknowledgement | Return no receipt from that operation. Open a fresh owner and verify from durable rows. Never remove a stale lock or repair a corrupt file automatically. |

Tested SIGKILL is **after** successful fsync and per-write lock release at
each boundary. Kill during the actual write can leave a stale lock or partial
line. Isolate, acquire the operating lock with human oversight only after
proving the previous process is dead, preserve the original, and diagnose
read-only. A compromised local filesystem user could rewrite unsigned
history. No encryption, distributed lease, multi-account shared store,
remote outbox delivery, cross-host exactly-once or trusted timestamp claim.

## External gates

The local PANDORA-like account model is not a connection to PANDORA. Native
PostgreSQL governed inference has host-specific reserve/settle ports; reusing
that provider flow as a generic resource authority would misrepresent
permission and accounting. CERBERUS, PANDORA, TÖEPÄRA, GENESIS and GOLIATH
remote endpoints remain unverified. No provider activation, real spending,
deployment, merge, externally hosted UI, or unrestricted executable code.

The next acceptance gate is authenticated external service evidence
(CERBERUS decision + PANDORA reservation bound to one digest) and a staging
transaction/restart proof with isolated PostgreSQL. Do not expose this CLI
as a network service.
