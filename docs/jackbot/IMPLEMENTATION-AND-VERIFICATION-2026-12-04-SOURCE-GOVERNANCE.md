# JACKBOT source-governance correction — 2026-12-04

## Starting checkpoint
- Repository: `antonioportfelli-boop/KRATT-PRIME`
- Branch / PR: `feature/kratt-5x-runtime-v3-reconciled-2026-12-03` / #91 (OPEN, DRAFT, UNMERGED at edit start)
- Starting feature HEAD: `9f618bbe1d8b026df7ef01673fecf00c6be0ab94`
- Base `main`: `65de35bab758e52c2afb3884204b964e30320162`
- Seven PR workflows at the starting HEAD: all `completed / success`.

## Defect and root cause
The GitLab account inventory contained 11 owned projects. The fabric treated all 11 as default GitLab source targets, generated a polling binding for every target, and the provider-host identity probe iterated every target on the connection. Account ownership was therefore treated as canonical-source promotion and caused project-level API reads without an explicit source decision.

## Implemented correction
- Retained all 11 GitLab project IDs and full namespace paths in the provider inventory.
- Removed automatic creation of GitLab SCM polling bindings from a fresh fabric.
- Account identity verification is independent of project verification and can succeed with an empty project target list.
- Provider probes read project endpoints only for source refs that have an explicit, non-disabled binding.
- Legacy generated GitLab bindings are preserved in append-only fabric history but migrated to `DISABLED`; migration no longer creates per-project bindings.
- GitHub's three existing explicitly configured repository bindings remain unchanged.
- Provider WRITE capability remains empty.

## Regression coverage added or updated
- Fresh inventory contains 11 GitLab project candidates and zero automatic GitLab bindings.
- Identity-only GitLab verification succeeds with no selected project.
- Legacy generated GitLab bindings migrate to disabled without losing delivery history.
- Default host execution performs no GitLab project endpoint reads.
- Explicitly binding one GitLab project causes reads only for its numeric project ID and namespace path.
- GitLab pipeline state classification continues to distinguish success/failure from nonterminal states.

## Verification status
Changes and regression tests are committed to the feature branch. GitHub Actions exact-HEAD validation is the required verification source after the push. No local test execution is claimed by this report.

## Known remaining P1 work
- Provider pagination is not complete: adapters request bounded first pages (30 rows) and do not follow provider pagination links/cursors. This requires per-page request evidence, rate limiting and stable continuation semantics.
- Real service-principal authorization, external PostgreSQL provisioning, a STEEL network receiver, TLS endpoint and externally reachable authenticated MCP transport are not established by this code change.
- GitLab's 11 projects remain candidates until each is explicitly classified by a separate binding decision. Inventory does not prove canonical 3XTRINITY ownership.

## Governance
READ-only provider operations only. No provider writes, merge, main-branch mutation, release, production deployment, production migration, secret operation or role change.


## Additional source-evidence gate — 2026-12-04

A binding now requires its own source target to appear in the currently verified connection evidence before activation. If a project binding is added after account identity was already verified, the runtime detects the missing target evidence and probes the provider again before activating the new binding. The provider-host evidence target list is deduplicated and exactly matches the selected binding sources.


## Persisted readiness revalidation — 2026-12-04

Effective binding readiness now checks the exact source reference against the current connection evidence. Even a persisted or caller-supplied `READY_FOR_HOST_ACTIVATION` state is exposed as `WAITING_FOR_SOURCE_VERIFICATION` when the binding's target is absent from verified evidence. This prevents a stale READY flag from bypassing the source-level evidence gate.


## Persisted evidence revalidation — 2026-12-04

Restored `VERIFIED_READ_ONLY` records are no longer trusted solely because a persisted lifecycle field says so. On fabric open, each currently verified connection's evidence is structurally checked, expiry-checked and passed to the host-owned verifier against the exact provider/account/target/capability binding. If verification is unavailable, returns false, throws, or the evidence is malformed/expired, the connection is durably downgraded to `CONNECTED_UNVERIFIED` before runtime polling can begin. A successful verifier can retain the verified state. This specifically covers process-local verifiers whose in-memory trust cache does not survive a restart.


### Revalidation binding-shape correction

Persisted fabric evidence is intentionally stored in a minimal form without duplicating provider identity fields. During restore validation, the fabric reconstitutes `connectionId`, `provider` and `accountRef` from the enclosing connection record before invoking the host-owned verifier; the target and capability context remains separately bound in the verifier input.


### Revalidation call-site correction

The restore path now reconstructs the identity fields from the owning connection immediately before invoking the verifier. The regular live-probe path already supplies these fields; both paths now use the same full evidence identity contract.


## Host startup and shutdown hardening — 2026-12-04

- Runtime initialization is coalesced: concurrent `open()` calls share one initialization promise and cannot race to seed or restore the runtime journal.
- Runtime `stop()` is safe before a successful open; it returns a stopped, unconfigured snapshot rather than throwing and masking the original startup error.
- The loopback server tracks whether it attempted to open the injected provider runtime. A listen failure triggers best-effort runtime stop and clears the ownership flag; closing an unstarted server does not stop a runtime it never opened.
- Server close still attempts HTTP shutdown if runtime stop fails, then surfaces the runtime stop error after server cleanup.


## Provider API pagination and per-page evidence — 2026-12-04

The read-only GitHub, GitLab and Netlify list adapters now implement bounded pagination without allowing a task to choose an arbitrary endpoint.

- GitHub and Netlify continuation is read from a provider `Link` header; GitLab's numeric `X-Next-Page` is also supported. A fallback to the next numeric page occurs only when a fixed `per_page=30` response contains exactly 30 rows and the provider did not supply pagination metadata.
- Every continuation URL is checked against the exact configured provider origin and the same endpoint path. Only the fixed pagination/filter query keys (`page`, `per_page`, `state`) are accepted, and existing filters must remain identical. Redirects remain disabled.
- Each page consumes a separate rate-limit unit and receives its own deterministic page request digest, idempotency key, read-evidence record and stored-result reference.
- A task reads at most five pages by default (configurable from 1 to 10) and is bounded by both a per-page response-byte limit and a total-response-byte limit. Reaching the page cap returns an explicit numeric `pagination.nextCursor`; a follow-on task resumes by supplying that number as `constraints.page`.
- The result retains its first-page `resultRef`/`evidenceRef` compatibility fields and also exposes all page references and a combined digest. No provider WRITE operation is introduced.

Regression coverage includes GitHub Link pagination, GitLab X-Next-Page, page-specific rate limiting and idempotency, bounded continuation/resume, invalid cross-origin links, and invalid cursor/configuration rejection. CI must validate the change before this implementation is considered verified.
