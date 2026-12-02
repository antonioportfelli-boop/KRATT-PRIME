# Integration evidence report — 2026-12-02

## Source and build evidence

| Evidence | Result |
|---|---|
| GitLab main / Lovable source match | PASS — both observed at `48c1e41c1a84bdf5e4d575afc63e75fa7182eab8` |
| GitLab P0 pipeline #409 | PASS — exact SHA `9bd06084de904d52ab7254e6e1f242e22d1e6447` |
| Blocking CI jobs | PASS — governance, KRATT tests, contracts, typecheck/lint quality, build smoke and evidence capsule |
| Formatting debt report | FAIL (non-blocking) — 194 files |
| GitHub PR #73 head CI | PASS — five recorded workflow runs on exact SHA `f3b35c9413ff29214f408eb35afccb715be41f3b` |
| GitHub PR #74 head CI | FAIL — current exact-head workflows failed |
| GitHub PR #75 head CI | FAIL — current exact-head workflows failed |
| GitHub PR #76 head CI | FAIL — current exact-head workflows failed |

## Runtime integration evidence

This report separates ChatGPT connector reads from KRATT server-side provider authentication.

| Provider | External application probe | Runtime state | Write |
|---|---|---|---|
| GitHub | Repository/PR/workflow records readable through connector | UNKNOWN / NOT_RUN | BLOCKED |
| GitLab | Project/MR/pipeline/job records readable through connector | UNKNOWN / NOT_RUN | BLOCKED |
| Lovable | Project read confirms publication and source SHA | UNKNOWN / NOT_RUN | BLOCKED |
| Netlify | Site/deploy record readable; upload-triggered, no commit/branch | UNKNOWN / NOT_RUN | BLOCKED |
| Supabase | Lovable reports database enabled | UNKNOWN / RLS NOT_RUN | BLOCKED |
| Base44 | App status reports build error | ERROR | BLOCKED |
| Asana | Existing program project located | UNKNOWN / runtime adapter NOT_RUN | BLOCKED |
| Linear | Existing engineering project located | UNKNOWN / runtime adapter NOT_RUN | BLOCKED |
| Slack | No runtime probe and no notification sent | UNKNOWN | BLOCKED |

No provider access token, refresh token, API key or credential secret was inspected, copied, logged or stored by this implementation work.

## Test coverage delivered in the feature branch

The branch adds tests for:
- GitHub, GitLab and Netlify fixed-endpoint GET request construction.
- Request/actor/provider/target/digest/idempotency binding.
- Active outbox lease and cancellation verification.
- Missing connection, denied policy and invalid target preventing HTTP access.
- Read-only capability declaration and write entrypoints blocked.
- 401/403 normalization; 429/5xx/timeout retry path.
- Bounded response handling and secret redaction.
- Evidence/result persistence failure preventing a completed receipt.
- Lifecycle denial for DISCOVERED, AUTHENTICATED, CONNECTED_UNVERIFIED, BLOCKED and UNKNOWN.
- PostgreSQL lease verification against current task payload.

These tests use mocked fetch, credential resolver, authorization and persistence ports. They are NOT live provider connectivity tests. Their execution status remains NOT_RUN until the new stacked GitHub Actions workflow completes on the feature head.

## Outstanding proof

1. Connect actual server credential resolution for each provider.
2. Bind the adapter factory to authenticated principal, capability policy and PostgreSQL store in the production-like runtime.
3. Provide durable evidence and response-result stores.
4. Add RLS and cross-tenant regression tests for Supabase.
5. Run the new feature branch CI on its exact head.
6. Implement or explicitly block Lovable, Supabase, Base44, Asana, Linear and Slack adapters after their API and credential contracts are verified.
