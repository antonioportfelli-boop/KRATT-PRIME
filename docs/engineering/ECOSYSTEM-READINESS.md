# 3XTRINITY / KRATT PRIME — ecosystem readiness register

**Snapshot:** 2026-12-08  
**Purpose:** evidence-backed source map, engineering candidate register and release gates.  
**Status:** `ENGINEERING IN PROGRESS` — this is not a production-readiness attestation.

## Executive determination

KRATT PRIME has a substantial tested core and several credible cross-system candidates. It is not yet safe to declare the 3XTRINITY ecosystem complete or production-ready. The two KRATT PRIME repositories have distinct, divergent histories; candidate PRs are not all based on current `main`; multiple control-plane surfaces are not connected to authenticated live data; and the current Netlify deploy is explicitly a production-context upload without a recorded Git commit.

The current safe posture is: preserve both repository histories, use the personal KRATT PRIME `main` as the active engineering workspace for the current review only, keep integration surfaces default-deny/read-only, and require explicit review before any source promotion or external activation. This document does **not** declare the personal repo the permanent canonical source over the organization repo.

## 1. Source and product boundaries

| System | Verified identity / source | Current role and state | Boundary / next gate |
|---|---|---|---|
| KRATT PRIME engineering workspace | [Personal repo](https://github.com/antonioportfelli-boop/KRATT-PRIME), `main` at `f7177fa0ccffa0da7dbb66ad8da9c2b4ccecc146` (2026-12-07 11:58:58Z) | Active workspace with core, runtime, orchestrator, console and AURA shell | Node 22; branch/PR-only changes. README explicitly says personal and org histories diverge and neither is declared canonical |
| Organization KRATT PRIME | [Organization repo](https://github.com/3XTRINITY-CORPORATION-AND-SOFTWARE/KRATT-PRIME), latest observed `main` commit `e0f1510e4aec2c2437404b7c88030a189fb5a340` (2026-11-29 06:25:39Z) | Separate repository with AURA root app and KRATT runtime material | Preserve as independent source until file-level provenance, histories, packaging and product ownership are reconciled |
| AURA | Root AURA shell inside the personal repo; separately described in org repo README | Visualization/client surface; not KRATT PRIME Console | Do not replace AURA with the Console; establish parity against its official source repo before any consolidation |
| KRATT PRIME Console | `products/kratt-prime-console/` in personal repo | Local-first Signal-to-Evidence UI; loopback local server | Local development only; health claims are local-development, no external connections/writes |
| GOLIATH | `packages/goliath-kernel/` in personal repo | Experimental kernel-facing specimen | Not the independent GOLIATH OS repository; do not conflate code specimen and product |
| FRAME.9 / STEEL / CERBERUS / PANDORA / TRINITY EDGE | Separate system/repository or product boundaries; adapters and event contracts exist in parts | Integration candidates, not one deployed runtime | Verify each counterpart repository, exact commit, authenticated transport, evidence verifier and ownership independently |

## 2. KRATT PRIME pull-request candidate register

### Preferred current OpenAI candidate

- **PR #100 — [Fix OpenAI reservation uncertainty and replay fencing](https://github.com/antonioportfelli-boop/KRATT-PRIME/pull/100)**  
  Branch: `fix/openai-claim-uncertainty-2026-12-08`  
  Head: `4bd2dc40171f4f0230ccb8ef0597df4f77560516`  
  Compared with current personal `main`: **6 commits ahead, 0 behind**. Six changed files.
- Exact-head GitHub Actions observations: CI run `47935667531` SUCCESS; KRATT hardening `47935667480` SUCCESS; KRATT PRIME CI `47935667558` SUCCESS.
- The fix treats the call to `reserveAndClaim` as an uncertainty boundary. Unknown/lost/malformed reservation results are marked for reconciliation; the adapter does not resolve a credential or send a provider request in that state. Explicit replay/denial remains fail-closed.
- The tests use fake host ports/transport. They do **not** prove that the real PANDORA reservation store, CERBERUS decision, TÖEPÄRA evidence verifier, secret manager or an actual provider path is connected. PR #100 remains Draft and must not be merged until independent review and durable-host integration evidence exist.

### Related / overlapping candidates

| PR | Branch | Current comparison to `main` | Finding / action |
|---|---|---:|---|
| [#99](https://github.com/antonioportfelli-boop/KRATT-PRIME/pull/99) | `feature/openai-responses-contract-2026-12-07` | 2 ahead / 0 behind | Parent OpenAI work is incorporated into PR #100's cumulative tree. Review duplication; do not merge both independently |
| [#98](https://github.com/antonioportfelli-boop/KRATT-PRIME/pull/98) | `feat/w03-jackbot-event-integrity` | 4 ahead / **11 behind** | Good event-store integrity work and exact-head CI runs passed, but branch is diverged. Reconcile patch against current main; do not merge as-is |
| [#92](https://github.com/antonioportfelli-boop/KRATT-PRIME/pull/92) | `feat/archidect-openai-governed-boundary-2026-12-04` | 3 ahead / **25 behind** | Older proposal-only OpenAI boundary with process-local spend/replay limits. Superseded in intent by newer governed adapter; review and retire/close only after duplicate accounting |
| [#67](https://github.com/antonioportfelli-boop/KRATT-PRIME/pull/67) | Wave 12 bounded outbox throughput | Stacked on adapter-contract foundation | Not independently mergeable to main. Requires PostgreSQL contention/restart tests and representative workload benchmarks |
| [#58](https://github.com/antonioportfelli-boop/KRATT-PRIME/pull/58) | Wave 2 PostgreSQL runtime candidate | Large historical branch, not mergeable to main | Earlier tests do not replace current exact-head validation; shared database, lease, nonce, migration and target-side fencing need supervised staging verification |
| [#41](https://github.com/antonioportfelli-boop/KRATT-PRIME/pull/41) | Wave 1–10 Observatory integration | Stacked on Wave 10 remediation branch | Contains historical test evidence; authenticated principal/authorizer, staging and source reconciliation gates remain |

No PR in this register was merged by this review. The preferred candidate is identified for review ordering, not approval to merge.

## 3. Verified CI and platform observations

### GitHub — personal KRATT PRIME

- Current `main`: `f7177fa0ccffa0da7dbb66ad8da9c2b4ccecc146`.
- PR #100 exact head: all three observed workflows passed, as recorded above.
- PR #98 exact head `408bdc31c07bdbfe018e455cf5b1060a90946cb7`: CI `47582098418`, KRATT hardening `47582098419`, KRATT PRIME CI `47582098433` all SUCCESS. Branch is now 11 commits behind current main, so this is not current-main integration proof.
- A passing unit or CI suite verifies only the checked code and test doubles. It does not prove external authentication, durable production semantics or deployment lineage.

### GitLab — `ARHIDEKT/my-side-project`

- Project ID `85678631`, private, default branch `main`.
- Latest observed pipeline #448, ID `3164180226`, SHA `ae2eb42a16bc4e2a32c4da8b479e98141d73108b`, status `success` with warnings.
- Jobs: `evidence_capsule`, `build_smoke`, `quality_baseline`, `contracts_unit`, `kratt_unit`, `repo_governance` succeeded. `format_debt_report` failed but is `allow_failure: true`; overall success must therefore be read as **passed with warnings**, not a clean quality gate.
- Open merge requests observed include JACKBOT JIF/1 (!53), CI formatting/PostgreSQL tenant isolation (!51), xAI health checks (!52), FRAME.9 (!47), plus other project MRs. Review each MR's actual source/target project and diff before promotion.
- GitLab project identity is distinct from the two GitHub KRATT PRIME repositories. Do not treat it as an automatic mirror.

### Lovable — KRATT Runtime Observatory

- Project ID `73811a83-bc19-46c1-bbec-2df468ace7c8`, latest observed commit `8f8a243fd3063d6a9cfd7bc4642553d30327ac00`.
- Project is not published; the Lovable agent status is `needs_attention` with `out_of_credits`. Database is not enabled.
- Audited client is read-only and GET-only. It accepts HTTPS (or localhost HTTP), bounds pagination/timeouts, validates API payloads and strips hash-chain internals. Default source is `NONE` / `NOT_CONNECTED`; optional DEMO rows are explicitly labelled and not mixed with LIVE data.
- It is correctly not presenting itself as a live connected observatory. Next gate: restore available build capacity, bind an independently authenticated read-only API and verify the exact deployment/preview without weakening the client's fail-closed behavior.

### Netlify — `kratt-fabric`

- Site ID `1082c1a5-9e71-43ca-a70d-cf4c1c30c942`.
- Current observed deploy ID `6b0bbd5d59c844d81da81c8d`: state `ready`, context **`production`**, created 2026-11-29 05:51:25Z, published 05:52:02Z, source `api`, title `Deploy triggered by upload`.
- Deploy metadata has `commit_ref: null`, `branch: null`, and `commit_url: null`. Thus Git-backed reproducibility/traceability is **UNVERIFIED**. A ready deploy is not proof that the release came from a reviewed PR.
- No deploy, publish, domain change or environment-variable change was made during this review. Next gate: prove the configured Git source and branch/commit/preview lineage from read-only settings before any release operation.

### Base44 — 3XTRINITY KRATT Integration Hub

- App ID `6ae4bb3a715e6e3a622dc661`; observed build status **ERROR** at version `64fd570fa4760caf7a2eb8af48fa3fec6eb9b74d`.
- Active branches: `main` and `feature/kratt-integration-gateway-v1`.
- Schema inventory returned 24 entities. Several security-sensitive models (including approval, grant, integration, execution-context and audit records) require a deliberate RLS/authority review before any live claims. This inspection did not attempt writes or prove effective database enforcement.
- Do not connect a provider, activate a grant, alter schemas or mark any integration CONNECTED until the app build is repaired and server-side policy, immutable audit, ownership and RLS behavior are independently tested.

### Asana and Linear tracking

- Asana project `KRATT PRIME — Governed AI Control Plane` (GID `1220081688791735`): **85 tasks; 15 completed; 70 incomplete** at inspection.
- Its P0 Fabric/source map and P0 Lovable/GitHub/Netlify release-chain tasks remain open. The current evidence belongs in those tasks; they must not be marked complete while the open gates remain.
- Linear project `KRATT PRIME — Hybrid Main` (`P-STE-4`) is still in `Planned`. Linear issue STE-118 is labelled Done, while its own description still says W02 producer identity and deployment remain unverified. A workflow status is not a substitute for source-backed acceptance evidence; reconcile status with actual evidence before treating the convergence path as complete.

### Slack and Figma

- Slack search surfaced only historical KRATT updates from 2026-11-04/05; no recent JACKBOT messages were returned. It is not current implementation evidence.
- Figma Weave search could not run because the Figma account is not linked to Weave in this session. No design-file review is claimed.

## 4. P0 release and trust gates

| Gate | Current state | Required evidence before promotion |
|---|---|---|
| Source-of-truth across personal/org KRATT repos | **OPEN** | File/commit provenance map, product ownership and explicit canonical-source decision; no blind history merge |
| OpenAI governed inference | **CODE + MOCK-CI PASS / HOST UNVERIFIED** | Real host ports for CERBERUS admission, durable PANDORA reserve/claim/replay, secret manager, TÖEPÄRA verification and controlled staging test |
| JACKBOT durable journal | **CANDIDATE CI PASS / REBASE REQUIRED** | Reconcile PR #98 to current main; validate single-writer assumption and actual storage semantics; independent replay/producer compatibility review |
| Outbox / PostgreSQL runtime | **PARTIAL / OPERATOR GATE** | PostgreSQL 16 staging with separate pools, lock contention, restart, lease expiry, stale-fence rejection, nonce race and target-side fence enforcement |
| Observability UI | **SAFE DISCONNECTED UI / BACKEND NOT CONNECTED** | Authenticated principal, read-authorizer, live API integration tests and preview source proof |
| Netlify source/release chain | **UNVERIFIED** | Git-backed site settings and preview deployment linked to exact reviewed commit; production remains operator-approved only |
| Base44 control plane | **ERROR / SECURITY REVIEW OPEN** | Restore build, inspect backend functions, verify all RLS paths and prevent client-controlled policy/grant/audit authority |
| Product-level 3XTRINITY integrations | **PARTIAL** | Per-product contract, exact repo/ref, authenticated handshake, least-privilege read verification, negative tests and evidence receipt |
| Multi-agent/JACKBOT interconnect | **PARTIAL** | Producer identity, authenticated transport, scoped inbox, durable replay fence, evidence verification and no self-approval |
| Release readiness / customer-facing claims | **NOT READY** | Reproducible build, source-bound SBOM/artifacts, security/dependency scan, usability acceptance, demo labeling, rollback and explicit release approval |

## 5. Required implementation order

1. **P0 — Source reconciliation:** build a file-level map for personal and organization KRATT PRIME plus AURA, FRAME.9, STEEL, CERBERUS, PANDORA, GOLIATH OS and Trinity Edge. Pin exact commits and classify each copy as canonical, adapter, specimen or archived candidate.
2. **P0 — Promote only one OpenAI implementation candidate:** independently review PR #100; account for PR #99 and #92 duplication; verify the durable host contracts before enabling any live provider path.
3. **P0 — Reconcile JACKBOT W03:** transplant/rebase PR #98's verified event-integrity patch onto current main, preserving the single-owner limitation and adding real durable-store evidence.
4. **P0 — Close deployment traceability gap:** prove Git/Netlify source configuration and build provenance; keep the currently published production deploy unchanged.
5. **P1 — Restore control-plane observability:** resolve Lovable capacity and Base44 build issue; keep all unverified providers disconnected and RLS deny-by-default.
6. **P1 — Cross-system contract verification:** run producer-to-consumer tests for FRAME.9, STEEL/AURA, JACKBOT/PROMETHEUS and CERBERUS/TÖEPÄRA/PANDORA. Verify exact source commit and end-to-end correlation/evidence chain.
7. **P2 — Platform and product readiness:** native Windows/Linux/Android packaging, signed artifacts, onboarding, commercial demo, recovery and operator runbooks.

## 6. Completion criteria

A work package may be marked **READY** only when all of the following are attached to its exact candidate commit:

- source repository, branch, commit and dependency lineage identified;
- contract, unit, integration, typecheck, lint and production-build gates pass on Node 22 where applicable;
- relevant security, dependency and secret scans pass;
- positive and negative authorization, replay, cancellation, timeout and uncertain-commit behavior is tested;
- durable-store and multi-worker claims are backed by real staging evidence (not mocks);
- provider/read-only connection state is backed by authenticated health and source retrieval; WRITE stays disabled until request-bound approval is verified;
- deployment artifact, preview and rollback are source-bound and reproducible;
- independent review and explicit release approval are recorded.

A test fixture, README statement, project listing, mock port, successful upload or workflow status alone does not satisfy these conditions.

## 7. Change record for this snapshot

- Read-only inspection across GitHub, GitLab, Lovable, Netlify, Base44, Asana, Linear, Slack and Figma/Weave.
- This document is the only proposed change in this branch.
- No source merge, main-branch write, production deployment, database migration, provider request, account permission change or external payment was performed. No credential was used, copied into an artifact or disclosed; an unrelated credential-bearing metadata field returned by a project API was excluded from this register.
