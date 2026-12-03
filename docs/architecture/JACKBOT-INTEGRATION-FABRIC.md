# JACKBOT v1.1 — Integration Fabric and Binding Registry

## Purpose

The integration fabric gives JACKBOT one governed catalogue for provider connections, resource identities, event bindings, correlation keys, delivery deduplication, probe evidence and connection freshness. It is a registry/coordination layer, not a second policy engine or a provider SDK.

## Verified resource identities discovered during implementation

- GitHub account namespace: \`antonioportfelli-boop\`
  - \`KRATT-PRIME\` — public repository, default branch \`main\`
  - \`FRAME.9\` — public repository, default branch \`main\`
  - \`STEEL-3XTRINITY-CORPORATION-OFFICIAL-APP-\` — private repository, default branch \`main\`
- GitLab project: \`ARHIDEKT/my-side-project\`, project ID \`85678631\`, private, default branch \`main\`.

These identities were read through connected GitHub/GitLab tools during implementation. That observation does not install the user's provider credentials into the KRATT runtime and does not prove that the local JACKBOT process can authenticate to those APIs.

## Seeded connections and bindings

Two provider connection descriptors are seeded:

- \`github-main\` — GitHub API origin, account reference, three repository targets and declared READ operations.
- \`gitlab-arhidekt\` — GitLab API origin, namespace reference, one private project target and declared READ operations.

Four source-to-JACKBOT bindings are seeded: KRATT PRIME, FRAME.9, STEEL and the GitLab project. They use a provider polling contract with a 60-second suggested interval, immutable event IDs, provider update cursors, stable correlation keys and idempotency keys.

All external connections start in \`DISCOVERED\`. Bindings remain \`WAITING_FOR_CONNECTION_VERIFICATION\`; after an authenticated, independently verified READ probe they still wait for a host-owned poll worker. The current module does not pretend to deliver provider events or open live event streams.

## Connection verification

Promotion to \`VERIFIED_READ_ONLY\` requires all of the following:

1. A host-injected provider probe using the existing governed read-only adapter path.
2. Evidence with exact provider, account, target, capability, adapter version, HTTPS GET transport, observation timestamp and expiry.
3. A host-injected cryptographic evidence verifier returning true for the exact connection binding.
4. Expiry enforcement. When evidence expires, health becomes \`STALE\` and reads are not considered ready.

Caller-provided \`verified: true\` flags are rejected. WRITE capabilities are forbidden in this registry. Future writes must use the existing KRATT scope intersection, request-bound approval, durable outbox and receipt controls.

## Binding and delivery semantics

- Binding contracts contain event allowlists, source/target references, schema version, cursor strategy, correlation key, deduplication key, polling interval and retry/delivery mode.
- Delivery records retain metadata and payload digests only; no provider payload or credential is copied into the registry.
- \`ACKED\` outcomes require an evidence reference.
- Delivery identity is keyed by binding + provider event ID + attempt. Repeated attempts with the same key are ignored.
- Delivery is described as \`AT_LEAST_ONCE\`; exactly-once external effects are not claimed.

## Persistence

The fabric accepts the existing PrimeStore contract. Its append-only hash-chained journal preserves connection descriptors, bindings and delivery metadata across restarts. PrimeStore provides integrity checking, not encryption or remote replication. Do not store API tokens, passwords, private keys or webhook secrets in the fabric.

The local console uses a volatile in-memory store for tests/previews. Direct CLI startup uses \`~/.kratt-prime/jackbot-fabric.journal\` by default, overrideable with \`KRATT_JACKBOT_FABRIC_STORE_PATH\`.

## Current limits

- The internal JACKBOT-to-orchestrator journal subscription is active in-process.
- GitHub/GitLab resource identities and binding contracts are configured.
- External provider probes are not activated until the host injects credential resolution, rate limiting, outbox verification, evidence storage and cryptographic evidence verification.
- No GitHub webhook, GitLab webhook, polling worker, Slack channel or Asana task subscription is activated by this change.
- No external WRITE, deployment, production migration or repository permission change is performed.
