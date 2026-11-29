# KRATT-PRIME — dual-repository reconciliation

Date: 2026-11-29
Target integration base: `3XTRINITY-CORPORATION-AND-SOFTWARE/KRATT-PRIME` at `cae8d89240dd0e4d1d668cc68990ec6e4a0bc9cf`.
Source evidence: `antonioportfelli-boop/KRATT-PRIME` at `782373cd7760a12141c75655dd890313c30f3021`.

## Repository truth

| Measure | Organization | Antonio |
|---|---:|---:|
| Main SHA | `cae8d89240dd0e4d1d668cc68990ec6e4a0bc9cf` | `782373cd7760a12141c75655dd890313c30f3021` |
| Tracked files | 335 | 159 |
| Unique paths | 219 | 43 |
| Shared paths | 116 | 116 |
| Identical shared blobs | 90 | 90 |
| Shared paths with different blobs | 26 | 26 |

The two default branches are not interchangeable releases. The new integration branch is hosted in Antonio's repository but begins at the exact organization `main` commit. This keeps its ancestry aligned to the intended upstream base and avoids pulling Antonio's unrelated default-branch divergence into this change.

## Source-of-truth decisions

1. Organization `main` owns the current Wave 2–11 runtime, orchestrator, Telegram, STEEL adapter, observatory and read-only Control Desk.
2. Antonio `main` is a source for additive WP-01/SIPA-11 evidence components, not a tree to copy wholesale.
3. AURA remains the root Vite visualizer. KRATT is the package/runtime family under the root application.
4. Do not import Antonio's older RSS/local orchestrator or `products/kratt-prime-console` in this increment. The organization tree has a different Wave orchestrator and `programs/web/kratt-control-desk`.
5. Do not import `packages/kratt-runtime/src/governed-execution.mjs` yet. It depends on policy, contracts, construction ledger, durable evidence and lease code whose shared-path blobs differ between repos. It needs a dedicated cross-version adapter and tests first.
6. GOLIATH stays telemetry-only: the XDP sample returns `XDP_PASS`; it is not a firewall or an enforcement kernel.

## Imported in this increment

- Approval envelope normalization and request-bound verification primitives.
- Canonical evidence payload serialization and digest verification.
- Closed-schema Fabric event validation.
- Fail-closed integration lifecycle and capability scope registries.
- Deterministic knowledge segmentation.
- Semantic preservation, preflight/postflight and Meridian-chain utilities.
- Matching source tests for each imported library.

These are additive libraries. They are not yet bound to production identity, KMS, durable approval nonce/revocation storage, external provider identities, staging Postgres, live STEEL or Telegram production.

## Known limitations preserved

- `InMemoryApprovalLedger` is explicitly a single-process prototype. It is not a production replay/revocation store.
- SHA-256 evidence digests detect content changes; they do not prove issuer identity, signatures or a trusted timestamp.
- Semantic integrity code is a conservative comparison/checking layer, not an NLP truth oracle. A PASS does not grant authorization.
- Capability checks still require authenticated server-derived principal, agent, connector, policy and approval context.
- The governed-execution bridge remains deferred until its imported contracts and runtime dependencies are reconciled against the organization versions.

## P0 and P1 repairs in this branch

### P0 — malformed manifests

The organization baseline `package.json` and `package-lock.json` each contain two full JSON documents concatenated together. The first `package.json` document ends at byte position 2141; the second document begins immediately afterward. The lockfile has the same defect at position 48191. This explains the `npm ci` EUSAGE error; it prevents typecheck/build from starting.

This branch combines the organization Wave 8–11 scripts with the additional runtime scripts in one valid manifest. The test script covers core, orchestrator and runtime suites. It restores a single valid npm lockfile with the same declared dependency ranges; no new dependencies or dependency ranges are introduced.

### P1 — STEEL repository identity

The prior mapper compared a GitHub `owner/repo` string to a KRATT target identifier and the test used a slash-containing evidence subject. The strict KRATT contract does not allow slash-containing evidence identifiers. The mapper now derives a stable `repo-<32 hex characters>` reference from the complete repository name and requires required evidence subjects to use that same reference. The route scope fixture is an exact relative file path, not a directory prefix. The core KRATT schema remains strict.

## Baseline CI evidence

At the organization baseline SHA, GitHub Actions showed:
- `npm ci` failed with `EUSAGE` because the lockfile was not parseable as one JSON document.
- Typecheck and build were skipped after installation failed.
- The core contract test run reported 404 tests: 398 passed and 6 failed.
- All six failures were STEEL mapper tests numbered 312–317.

This branch contains focused fixes for these defects. Its CI must run on the exact branch SHA before a successful validation claim can be made.

## Explicit non-actions

- Neither repository's `main` was modified.
- No branch could be created inside the organization repository because GitHub returned 403 for Git ref creation. The integration branch is in Antonio's repo and is based on the exact organization SHA.
- No merge, release, production deploy, Netlify production change, secret rotation, role change or external provider write occurred.
- No claim is made that KMS, production Postgres, Telegram webhook/payments or upstream STEEL integration is operational.
- This branch is an integration candidate, not a signed release.

## Next release gates

1. Run and pass install, all core/orchestrator/runtime tests, typecheck and build on this exact branch SHA.
2. Add a production-grade signature/key-status verifier and durable atomic nonce/revocation store for approval artifacts.
3. Bind the new evidence primitives to the existing organization policy and authorized-dispatch path without creating a second authorization engine.
4. Port governed execution only after its task/policy/ledger/ECK/lease contracts are reconciled and proven by negative tests.
5. Validate real staging Postgres transactions, lease fencing, late-worker cancellation and recovery.
6. Validate the STEEL adapter against the owning upstream schema and a live read-only contract fixture.
7. Create a release manifest binding repository, branch, commit, environment and independent verification artifacts.