# Third Wave IV — durable replay and independent CI evidence

Review candidate, 2026-12-18. Production admission stays DENY. No deployment, dispatch, external runtime integration, account changes or financial operations are enabled.

## Source review

GitHub repository `antonioportfelli-boop/KRATT-PRIME` has provider ID `1440426380`. Reviewed main at `b5ec80f11f399d073d72dcfe09a74f438fb59f2f` (tree `8c695307ff12b49b22c9e88a246ddac24a7ed9ec`). Latest merged [#167](https://github.com/antonioportfelli-boop/KRATT-PRIME/pull/167) preserved bounded response reads and sequential pagination. Main also includes the restored business assertion and [#161](https://github.com/antonioportfelli-boop/KRATT-PRIME/pull/161) at `2b1f585156499785c4f7bd45b4d05499b3b8fc22`.

[#164](https://github.com/antonioportfelli-boop/KRATT-PRIME/pull/164) remained a draft. The full diff from the #161 merge to `d2576991d3fee9b8333e9e6ce687e13b018b0fa9` added 106 lines in two files. Both trusted capture and its tests are included verbatim. [Durability #109, job 154823414779](https://github.com/antonioportfelli-boop/KRATT-PRIME/actions/runs/50201412793/job/154823414779) logged checkout of that SHA, Node 22.24.0 and 1084 passing root tests. Its evidence applies to III only. The draft PR records the new candidate SHA and independent job observations.

## Host contract

Use the modules under `packages/kratt-core/src` in a trusted Node 22 process. See `packages/kratt-core/test/tw4-fixture.mjs` for exact test-only statement shapes. Never import fixture keys, responses or credentials into a host.

1. Authenticate the CIA snapshot and enforce the durable minimum trust revision outside the request. Pin tenant, request ID, a fresh 32-byte random challenge encoded as lowercase hex, root and evidence source SHAs, minimum release revision, read-only credential provider, PostgreSQL pool and immutable policy in the host. Keep credentials and JWTs out of telemetry. Limit request bodies before decoding. Set finite pool acquisition timeouts.
2. The policy fixes one sandbox operation, component, executor key, engineering policy digest and exact CI pin. One selected CRF source and one required job per decision are supported. Additional required jobs or selected components block this profile. Never substitute one job for a multi-job release policy.
3. Use CIA `signStatement` with distinct domains. ARHIDEKT signs CRF source selection, identity and nonce. TÖEPÄRA signs the capture. The component key signs the execution statement. ARHIDEKT separately approves the exact attestation digest, operation, tenant, challenge, request, nonce and trust revision. The CIA field `keyId` identifies each issuer. No key material is accepted from the proof.
4. Apply migrations 0010 through 0013 in order in a private schema using a migration owner. Keep the application off owner and BYPASSRLS credentials. Migration 0013 relies on the 0012 tenant mapping and grants no login privileges. A separately provisioned proof writer needs SELECT, INSERT and UPDATE of state, consumed_ms and execution_digest, with schema usage and access to the existing tenant predicate. Missing access fails closed. Keep the search path fixed to trusted schemas. Keep fsync enabled.
5. Call `createPostgresNonceLedger(host).issue(signedNonce)`, then `bind(signedNonce)`. Binding commits to the full signed body including the three digests, times and intended operation. The host alone exposes `inspect`, `expire` and `revoke`. Use `createRuntimeAuthorization(host).authorize(request, signedApproval)` for actual consumption. Never accept a precomputed ledger receipt or authorization flag from an RPC.
6. `verify` reports evidence only. `eligible` rechecks an unconsumed bound row. Neither grants permission. Only a successful `authorize` transaction can return AUTHORIZED for SANDBOX_VERIFY_ONLY. A lost COMMIT acknowledgement yields DENY. Inspect durable state via a fresh connection before recovery. Never clear terminal rows to retry. A consumed nonce records a decision and conveys no evidence that an operation ran.

## Security review and limits

| Threat | Enforcement and residual boundary |
| --- | --- |
| Concurrency, replay, rollback | PostgreSQL row lock, wall time after waiting, conditional update, synchronous commit and unique tenant-scoped nonce, request, challenge and attempt. The trigger prevents terminal mutation. Retain tombstones and protect database backups against rollback. OMEGA retains responsibility for settlement and leases. |
| Confused issuer or repo | CIA checks component, tenant, exact source SHA, validity and revocation. Signed policy and CRF pins must match API identity, commit, source bytes and captured records. Revocation still requires timely authenticated host snapshot refresh. |
| Forged CI success | Read-only API plus RS256 signature pinned to the provider issuer and host key ID. Enforce audience, subject, SHA, workflow revision, event, execution and temporal claims. No token-directed discovery. The host must obtain and rotate authenticated issuer keys. A provider outage, unexpected redirect or missing claim denies. |
| Artifact substitution | Hash actual local archive bytes up to 16 MiB. GitHub checks the provider digest, size, artifact ID, name, run, source and job interval. GitLab independently reads the exact job archive and compares its hash. The executor separately signs the digest. Neither OIDC alone nor an API success signs artifact bytes. |
| Mutable inputs and stale approval | Snapshot inputs, recheck trust and policy, and carry the shortest expiration through the SQL update and acknowledgement. Time and trust administration are host responsibilities. |
| Cross-repository escalation | Exchange the original signed statements. Reverify every peer against a separate local binding and local CI material. No token exchange, automatic source selection, transitive authority or cross-repository execution. The exchange result cannot authorize a runtime. |

GitHub OIDC authenticates the workflow and attempt. Job membership comes from the attempt-specific API. Artifact metadata binds a run and creation interval, which cannot isolate the uploader among overlapping jobs. GitLab uses the unique retry job ID as the attempt identity and requires same-project job and configuration claims. The reader accepts a complete GitHub job page of at most 100 items. Redirected GitLab archives, externally hosted CI configuration, tokens lasting over ten minutes and PR merge SHA substitutions fail closed. The profile requires a live short-lived token during verification. Long-term offline provenance and native Sigstore bundle verification remain unverified. No production trust root or credential is installed here.

Provider references include [GitHub OIDC](https://docs.github.com/en/actions/reference/security/oidc), [artifact metadata](https://docs.github.com/en/rest/actions/artifacts), [GitHub artifact attestations](https://docs.github.com/en/actions/concepts/security/artifact-attestations), [GitLab job ID tokens](https://docs.gitlab.com/ci/secrets/id_token_authentication/), [job archives](https://docs.gitlab.com/api/job_artifacts/) and [GitLab SLSA](https://docs.gitlab.com/ci/pipeline_security/slsa/).

## Independently inspected sources

These observations constrain adapter identities and confer no canonical selection or runtime status.

| Component | Provider ID and checked main | Interface observed |
| --- | --- | --- |
| KRATT PRIME | GitHub 1440426380, `b5ec80f11f399d073d72dcfe09a74f438fb59f2f` | CIA, CRF, engineering reconciliation, OMEGA journal and lease, source admission and governed sandbox |
| FRAME.9 | GitHub 1408364881, `18eab40a83c72b8977ce896ce8d72a29226aeb50` | `tools/host-probe/frame9_host_probe.py` exports host snapshots |
| STEEL | GitHub 1368970656, `12fe999789fe7c415baa6a09139a95d8e3f4acc7` | `src/lib/aura/engine.ts` exposes an audio analyser |
| AURA | GitHub 1373705973, `22caaeac17bf157cc6354d570f574bff2731e644` | `src/App.tsx` uses simulated spectrum |
| GOLIATH OS | GitLab 86121543, `959e03afa46c2c144f7810d94df409998aa02fd1` | `.gitlab-ci.yml` and `scripts/w03-frame9-real-probe.mjs` pin FRAME.9 above and older KRATT `9d200fcefccc19406230c4ab23d7aacc8d37a4d1` |
| TRINITY EDGE | GitLab 85678631, `28ab8b0fb00ef33bb38cbc7c6d652df03258b625` | `src/lib/platform/edgeflow-engine.ts` identifies MOCK_DEMO. No dedicated identity verified |
| PANDORA | Same GitLab project and commit, separate source inspection | `src/routes/pandora.tsx` uses a ledger interface. No dedicated identity verified |

The last two names are reserved in the exchange contract and denied by the adapter registry. No other repository was modified. Actual peer support for TW4 issuance remains unverified.

## Reproduction

Use Node 22 and an isolated disposable PostgreSQL 17 instance on 127.0.0.1 with database `kratt_inference_test`. Set `KRATT_INFERENCE_TEST_DATABASE_URL` privately. The disposable integration harness requires schema privileges. Existing isolation suites use temporary database roles. Never point the harness at an operational database.

```sh
set -eu
test -n "$KRATT_INFERENCE_TEST_DATABASE_URL"
node -e "if (process.versions.node.split('.')[0] !== '22') process.exit(1)"
npm ci
npm test
npm run typecheck
npm run build
node --test packages/kratt-core/test/sovereign-tw4.test.mjs packages/kratt-orchestrator/test/sovereign-tw4-postgres.test.mjs
OMEGA_BENCH_SAMPLES=8 node --test --test-concurrency=1 packages/kratt-orchestrator/test/integration/*.test.mjs
```

The root test globs discover the new suites. The focused run requires 17 passes with zero skips. The legacy GEB service restart additionally requires the disposable CI Docker container. Database tests use PostgreSQL, including deferred rollback and independent worker exits. Provider responses, OIDC signatures and sandbox approvals in tests use local fixtures. CI run logs independently demonstrate only what was checked out and executed.
