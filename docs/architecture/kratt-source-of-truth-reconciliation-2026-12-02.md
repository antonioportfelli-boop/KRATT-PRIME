# KRATT PRIME source-of-truth reconciliation

**Review date:** 2026-12-02  
**Status:** SOURCE-OF-TRUTH CONFLICT — OWNER DECISION REQUIRED  
**Scope:** Read-only comparison of the organization repository, the personal fork, current PR work, and the two main-branch file trees.  
**Change boundary:** This report does not merge, rebase, retarget, or rewrite either repository.

## Executive finding

There is no evidence-based basis to declare either repository the sole canonical KRATT PRIME source today.

The organization repository contains the broader current execution/runtime implementation and is the stronger candidate for the engine baseline. The personal fork contains distinct governed-execution, adapter, integration-registry, evidence, and security-hardening work that is not present in the organization main tree. Both contain unique functionality that must be preserved.

**Recommended interim model:** treat organization main as the *operational-engine candidate* and the personal fork as the *governance/integration development candidate*. This is a working classification, not a canonical-owner decision. Use module-level, contract-first integration after owner approval. Do not perform a whole-repository merge.

## Repositories and exact heads

| Role | Repository | Branch | HEAD |
|---|---|---|---|
| Organization source | `3XTRINITY-CORPORATION-AND-SOFTWARE/KRATT-PRIME` | `main` | `e0f1510e4aec2c2437404b7c88030a189fb5a340` |
| Personal fork | `antonioportfelli-boop/KRATT-PRIME` | `main` | `2bb65273b3fd8603fc13fb7e3795a02548c53a46` |
| Personal PR #73 | `antonioportfelli-boop/KRATT-PRIME` | `repair/main-package-manifest-2026-11-29` | `f3b35c9413ff29214f408eb35afccb715be41f3b` |

The personal repository is a fork of the organization KRATT PRIME repository.

GitHub's cross-fork comparison reports:
- personal ahead: **113 commits**;
- personal behind: **377 commits**;
- merge base: `ef3422809bbc54381a9ca3a15904727074ca0b16`;
- 186 files changed on the personal ahead side of that commit comparison.

The 186-file figure is **not** the complete two-tip filesystem delta. It is the changed-file set returned for the ahead-side comparison.

## Full recursive tree comparison

Both recursive Git trees were read from their exact main HEADs and neither response was truncated.

| Measure | Result |
|---|---:|
| Organization tree entries | 399 |
| Personal tree entries | 290 |
| Shared paths | 194 |
| Shared paths with identical blob SHA | 125 |
| Shared paths with different blob SHA | 69 |
| Organization-only paths | 205 |
| Personal-only paths | 96 |

This is a material source conflict, not a simple branch lag.

### Organization-exclusive implementation

The organization tree has substantial unique runtime and integration content, including:
- additional `packages/kratt-core` modules for adaptive bootstrap, phase-upgrade/phase-11 execution, runtime observability, semantic policy authorization, Telegram integration, word-semantic modeling, reflection/recovery, and related tests;
- `packages/kratt-runtime` modules and CLI surfaces;
- `packages/goliath-kernel` Rust/eBPF components and workflows;
- `programs/telegram` and `programs/web`;
- Wave 9/10, Phase 10/11, CHIRO-X, runtime, hardware, and worker documentation/workflows.

### Personal-fork-exclusive implementation

The personal tree has distinct governance and integration components, including:
- adapter contracts and registries;
- integration capability registry and platform portfolio;
- approval evidence, evidence integrity, fabric events and compatibility;
- bounded security telemetry and semantic-morphosis modules;
- governed execution bridge and related security/architecture documents;
- the KRATT PRIME product console;
- productization, conformance, Wave 4.1 and WP-01/WP-04 materials.

### Shared but divergent paths

69 shared paths have different blob identities. High-risk review targets include:
- root package manifests and lockfiles;
- `packages/kratt-core/src/contracts.mjs`;
- `packages/kratt-core/src/policy.mjs`;
- `packages/kratt-core/src/trusted-runtime.mjs`;
- `packages/kratt-core/src/postgres-outbox-store.mjs`;
- core test files and CI workflows;
- shared Goliath kernel files and architecture/security documents.

These files require semantic/API/behavioral comparison, not line-count or build-only acceptance.

## Existing PR inventory and dependency constraints

The personal KRATT repository currently has the following open draft PRs. Their work must be preserved.

| PR | Scope | Observed constraint |
|---|---|---|
| #75 | Cross-platform control-plane catalogue | Draft; targets personal main |
| #74 | GitLab/TinyFish bridge | Draft; targets personal main |
| #73 | Main package/manifest repair | Draft; targets personal main; exact HEAD checks pass |
| #67 | WP-04 adapter-contract foundation | Draft; stacked on `feature/wp-04-adapter-contract-foundation-2026-11-27` |
| #58 | PostgreSQL governed runtime | Draft; old base SHA; currently not mergeable |
| #46 | Phase 11 reconciliation | Draft; stacked on Wave 10 remediation branch |
| #41 | Observatory HTTP / STEEL trust | Draft; based on #38 head; not currently mergeable |
| #38 | Wave 10 Observatory hardening | Draft; based on #36; not currently mergeable |
| #36 | Runtime Observatory | Draft; old main base; 128 commits |
| #12 | Hardware-aware runtime | Draft; old base; not currently mergeable |

Dependency observations:
- #36 is the parent of #38.
- #38 is the base of #41 and #46.
- #67 depends on the WP-04 adapter-contract branch.
- #58, #36 and #12 have stale-looking base SHAs.
- Do not retarget any of these automatically. The complete branch dependency graph and unique code ownership must be reviewed before any stack changes.

## PR #73 semantic review — not an architectural acceptance

PR #73 is OPEN, DRAFT and reported mergeable. Its exact head is `f3b35c9413ff29214f408eb35afccb715be41f3b`, based on personal main `2bb65273...`. Five workflow runs for that exact head returned completed/success.

The diff removes repeated/malformed declarations in `policy.mjs` and `semantic-integrity.mjs`, preserving the named exported functions. It also removes a repeated dispatch block from `postgres-outbox-store.mjs` and adds correlation-ID validation/recording. This is directionally consistent with the manifest-repair goal.

Acceptance still requires:
1. compare every removed block against the organization implementation and all consumers;
2. verify that no distinct policy, authorization, semantic-integrity or outbox behavior was lost;
3. test `policies: null` explicitly, because the PR contract change permits it while the policy evaluator must remain fail-closed;
4. verify package export maps, lockfile consistency, and downstream imports;
5. run end-to-end authorization, outbox retry, cancellation, and audit-chain tests.

A green build is not sufficient proof of semantic equivalence. The stated 367 KRATT Core tests are evidence for the tested PR head, not proof of whole-ecosystem integration.

For both exact main HEADs, the connected workflow/status queries returned no run records. Main-branch CI status is therefore **not verified by this audit**; an empty connector response is not proof that no workflows exist.

## Module ownership proposal

| Module / capability | Strongest current source candidate | Notes |
|---|---|---|
| Execution/runtime observatory, Phase 10/11, Telegram runtime, reflection | Organization main | Broader unique runtime tree; verify operational dependencies |
| Goliath kernel Rust/eBPF | Organization main | Kernel package is not the same as a complete GOLIATH OS |
| Governance, adapter contracts, integration catalogue | Personal fork | Distinct unique modules; not integrated merely by existing in the fork |
| Approval evidence, capability registry, security telemetry | Personal fork | Require compatibility review against organization policy/runtime APIs |
| Policy/contracts/trusted runtime/outbox | Both | Divergent implementations; highest-priority semantic comparison |
| Product console | Personal fork | UI surface; do not treat as runtime execution |
| CI and release workflows | Both | Different workflow sets; reconcile security permissions and coverage deliberately |

## Safe integration strategy

1. **Freeze the two observed main HEADs as immutable audit references.** Re-read both refs before any implementation branch is created.
2. **Create a module ownership map.** For each module, record source SHA, public exports, dependencies, storage/schema requirements, tests, and owning team.
3. **Define compatibility contracts.** Standardize typed event envelopes, request/approval evidence, adapter lifecycle, cancellation, idempotency, durable outbox and provenance before moving modules.
4. **Build a compatibility harness.** Run each candidate module against fixtures and tests from both sources. Include negative/fail-closed tests.
5. **Integrate by focused feature branches.** Prefer small, reviewable, one-directional module ports or adapters. Do not merge the two long-diverged histories wholesale.
6. **Preserve PR stacks.** Retarget only after branch graph review and explicit owner approval.
7. **Promote canonical ownership only after acceptance.** Require evidence from tests, security review, data migrations, release ownership and rollback procedure.

## Open owner decisions

- Which legal/organizational repository is the release owner for KRATT PRIME?
- Is organization main the runtime source and personal main the governed control-plane source, or is a different ownership split intended?
- Who owns each shared divergent core module?
- Which PR stack is the approved source for WP-04 and Phase 11?
- Which repo and workflow set defines the signed release artifact?
- What is the approved path for consolidating unique modules without discarding history?

## Change and rollback record

This report is documentation only. It is committed on the isolated branch `audit/runner-v4-source-reconciliation-2026-12-02` created from personal main `2bb65273...`. It does not modify either main branch or any existing PR branch.

Rollback: close the documentation-only draft PR or revert this documentation commit on its feature branch. No runtime, schema, production data, credentials, permissions or deployment settings were changed.
