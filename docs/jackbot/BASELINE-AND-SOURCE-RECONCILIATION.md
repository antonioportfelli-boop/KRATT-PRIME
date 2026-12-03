# JACKBOT source reconciliation baseline

**Captured:** 2026-12-03  
**Repository:** antonioportfelli-boop/KRATT-PRIME  
**Control branch:** main  
**JACKBOT integration candidate:** feature/jackbot-host-readiness-v1.4-2026-12-03

## Source of truth

The GitHub API reported main at commit 8058588b2155b706de014f7f44d65cde433cec89, a verified merge commit for PR #87, created at 2026-12-03T15:21:01Z. The tree at that commit is 103e3f64d5bf10075ffac3e5863c8be908fa1b78.

PR #86 and PR #87 are closed and merged:
- PR #86 merged at 2026-12-03T15:02:47Z.
- PR #87 merged at 2026-12-03T15:21:02Z.

PR #88 and PR #89 remain OPEN / DRAFT / UNMERGED at this baseline:
- PR #88 head 07fd7da3e9bcc83adb16a56ab6e2330b8b08fae6, base 8058588b2155b706de014f7f44d65cde433cec89.
- PR #89 head a20e6e339484e4de04c66f7e15223ff147fa3ff0, same base.
- Commit comparison confirms PR #89 is three commits ahead of PR #88 and contains the same implementation plus fail-closed host-readiness code. PR #89 is therefore the non-duplicative continuation branch.

The current main CI run inspected for 8058588b2155b706de014f7f44d65cde433cec89 completed successfully (run 47137493312). At the exact PR heads, the four inspected workflow runs on PR #88 (run IDs 47144309422, 47144309431, 47144309630, 47144309648) and PR #89 (run IDs 47151478979, 47151479055, 47151479264, 47151479777) completed successfully. These results establish CI status only; they do not prove provisioned PostgreSQL, real JACKBOT provider credentials, STEEL deployment or production readiness.

## Existing JACKBOT implementation

Already on main:
- jackbot-loop.mjs: bounded, observe-only in-process journal observer.
- jackbot-integration-fabric.mjs: source and binding registry, read-only capability declarations, connection verification gate, delivery provenance.
- governed-read-only-http-bridge.mjs and read-only-http-adapters.mjs: governed fixed-provider GET adapter foundation.
- postgres-outbox-store.mjs: authorized intent reservation and durable outbox state.
- local-server.mjs: loopback-only local console and read-only fabric inspection routes.
- Existing tests for event observation, fabric, provider adapter policy and local console behavior.

Proposed in PR #88/#89, not part of main at this baseline:
- jackbot-runtime.mjs: polling coordinator, durable cursor and delivery-attempt state, at-least-once delivery with deduplication.
- jackbot-provider-host.mjs: host composition around the existing KRATT outbox, fixed GET adapters, identity verification and delivery transport.
- steel-jackbot-transport.mjs: HMAC-signed metadata envelope and receipt-verification transport.
- jackbot-host-readiness.mjs: fail-closed operational readiness gate.
- PostgreSQL inbox migration proposal for the STEEL receiver.

The provider host requires host-injected dependencies. It does not provision its own database, service principal, credential resolver, read authorizer, provider identity verifier, evidence store or result store.

## Provider and repository inventory

### GitHub

The connected GitHub account identifies as antonioportfelli-boop. The connector can read the KRATT-PRIME and FRAME.9 repositories. It also reports access to the organization repository:

3XTRINITY-CORPORATION-AND-SOFTWARE/STEEL-3XTRINITY-CORPORATION-OFFICIAL-APP-

The organization STEEL repository is non-empty, public, and had main at 12fe999789fe7c415baa6a09139a95d8e3f4acc7 during inspection. The user's personal repository with the same STEEL slug is a separate private repository with size zero. The JACKBOT default registry must target the organization repository, not the empty personal repository.

Repository-level connector permissions are reported independently for each repository. They do not prove that JACKBOT's runtime credential resolver and provider identity verifier are configured.

### GitLab

The connected GitLab account enumerated ten owned projects. Relevant projects include:
- ARHIDEKT/my-side-project (project ID 85678631, private, default branch main).
- ARHIDEKT/goliath (project ID 82516725).
- ARHIDEKT/goliath-os (project ID 81619867).
- goliath-os1/goliath-os (project ID 86121543).
- 3xtrinity/goliath-os and 3xtrinity/goliath-os-2.
- Two STEEL project copies under goliath-os1 and goliath-os-demo2.

The latest ten pipelines returned for project 85678631 were all failed, on branch feature/wave8-p1-formatting-ratchet-2026-12-03. The latest inspected was pipeline 3147977413 at SHA 144fc663645fe1cb7aab28a0063510fa32935b8c. This is an external project-health observation, not a JACKBOT runtime test. A broad GitLab merge-request listing timed out; no conclusion about an empty MR queue is justified.

### STEEL runtime integration

The organization STEEL repository has a Vite/TanStack Start structure. Its package manifest uses @tanstack/react-start; the root tree did not show the proposed server/api or server/routes Nitro layout or a root Nitro configuration. The personal STEEL repository is empty. A receiver must be integrated into the actual TanStack Start/server conventions after inspecting the relevant server runtime and database adapter; the draft Nitro route proposal must not be applied blindly.

## Runtime and evidence boundary

The repository's PrimeStore is an append-only, hash-chained local journal. Its own status explicitly reports encrypted: false and remoteSync: false. It is not a provisioned PostgreSQL service, encrypted archive, backup or multi-host synchronization service.

The default local console starts the in-process JACKBOT observer and fabric, but does not inject a provider runtime. Its health response explicitly reports external connections and external writes disabled and provider runtime NOT_CONFIGURED. Provider probes return unavailable until a trusted host supplies the required verifier and provider dependencies.

The ChatGPT-facing API/MCP path was not connected or externally reachable at baseline. A repository API or MCP tool definition does not create an automatic connection to a ChatGPT conversation.

## Required follow-up

1. Continue from PR #89, not PR #88, and keep the branch Draft.
2. Provision no secrets or production infrastructure from this change. Record the host contract and keep providers disabled until all trust dependencies are injected.
3. Connect the provider host to a durable metadata event store and evidence-backed graph.
4. Add deterministic analysis, versioned JSON/Markdown reports and an authenticated GET-only information API.
5. Expose only fixed read tools; configure an explicit supported connector/retrieval path before claiming ChatGPT connectivity.
6. Correct the default STEEL source identity to the organization repository.
7. Inspect the actual TanStack Start server conventions before proposing the STEEL receiver.
8. Run full tests and CI at the resulting exact feature-branch head. Verify external provider calls separately from mock and CI results.

## Classification

- Implemented on main: observer loop, integration fabric, governed read adapter foundation, PostgreSQL outbox contract.
- Implemented in open Draft PRs: provider runtime/host composition, signed STEEL transport, readiness gate.
- Externally verified through connected account APIs: repository metadata and PR/CI metadata retrieved by this audit; GitLab owned-project/pipeline metadata retrieved by this audit.
- Not externally verified as a running JACKBOT service: PostgreSQL host, real provider credential resolver, durable provider poll cycle, remote information API, ChatGPT connector, STEEL receiver deployment.
- Deployed: not established by this audit.


## Live reconciliation refresh — 2026-12-03 20:40 UTC

> This section supersedes the older PR head, GitHub inventory count, and GitLab inventory snapshot recorded in the original baseline above.

- KRATT PRIME `main` remains `8058588b2155b706de014f7f44d65cde433cec89`.
- PR #88 remains OPEN / DRAFT / UNMERGED at `07fd7da3e9bcc83adb16a56ab6e2330b8b08fae6` (14 commits, 17 changed files). Its original exact-head CI had four successful workflows; this PR is independently maintained and is not the active continuation.
- PR #89 remains OPEN / DRAFT / UNMERGED at the pre-documentation implementation checkpoint `fe348cde43ffbbd341f89b7d70695ca9e544b342` (28 commits, 43 changed files). It remains the continuation line; no changes were applied to PR #88.
- Exact-head PR #89 workflows at `fe348cde43ffbbd341f89b7d70695ca9e544b342`: CI run 47198627102 PASS; KRATT PRIME CI run 47198627105 PASS; hardening run 47198627151 PASS; performance run 47198626931 PASS.
- The connected GitHub account inventory returned 26 repositories. Only KRATT PRIME, FRAME.9, and canonical organization STEEL are currently registered as core targets; see `PROVIDER-INVENTORY.md`.
- The connected GitLab account currently returns 11 owned projects. All 11 have been inspected for project identity, default branch, branch count, latest default-branch commit, open merge requests, and recent pipeline summaries; see `PROVIDER-INVENTORY.md`.
- The canonical organization STEEL repository is Vite/TanStack Start with a configured Nitro Vite plugin, existing `server/middleware`, app-data server modules and migrations. The receiver is not installed; the project was not modified.
- Netlify site `kratt-fabric` (site ID `1082c1a5-9e71-43ca-a70d-cf4c1c30c942`) returned a latest READY production deployment created 2026-11-29T05:51:25.438Z. This is Netlify account metadata, not proof that JACKBOT polls Netlify.
- Current external connector reads do not prove JACKBOT provider credentials, host identity, real service-side authorization, PostgreSQL provisioning, ChatGPT connector configuration or background ingestion.
- No main-branch write, merge, production deployment, role change or secret operation was performed.


## Provider-host console injection refresh — 2026-12-03

The local console now has an explicit optional `jackbotProviderHost` injection contract. When supplied by a trusted host, the console adopts that provider host's own fabric, exposes the same host runtime snapshot, routes run/start/stop to the same provider-host object, opens it through the server lifecycle and stops it on shutdown. Supplying both the legacy `jackbotRuntime` and `jackbotProviderHost` is rejected as ambiguous.

This is a tested host-injection seam, not an active provider connection. The default CLI startup still creates only the local fabric/observer and does not create provider credentials, authorizer, identity verifiers, PostgreSQL stores, STEEL transport configuration or a JACKBOT service principal. No external JACKBOT poll is enabled by this commit.
