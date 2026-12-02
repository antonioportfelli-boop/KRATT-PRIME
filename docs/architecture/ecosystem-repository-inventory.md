# 3XTRINITY ecosystem repository inventory

**Review date:** 2026-12-02  
**Classification rule:** Repository presence, code presence, CI success, or a deploy URL alone does not prove a module is operational. The status below is about source maturity and identity, not a production-readiness certification.

## Status legend

- **ACTIVE SOURCE** — current application/engine source with substantive implementation; still subject to release and security acceptance.
- **DEVELOPMENT SOURCE** — substantive development code, but incomplete, unbound, mock, or not yet accepted as production source.
- **FORK** — a related fork with unique code; not automatically canonical.
- **PLACEHOLDER** — minimal repository or documentation shell.
- **ARCHIVED** — explicitly archived.
- **UNKNOWN** — source identity or operational status cannot be established from the available evidence.
- **NOT FOUND** — no source confirmed in the searched scope; this does not prove global non-existence.

## Repository inventory

| Module | Repository / source | Observed state | Classification |
|---|---|---|---|
| KRATT PRIME engine | `3XTRINITY-CORPORATION-AND-SOFTWARE/KRATT-PRIME` | Main `e0f1510e4aec2c2437404b7c88030a189fb5a340`; 399 recursive tree entries; broader unique runtime, orchestrator, observatory, phase-11, Telegram and kernel content | **ACTIVE SOURCE candidate** |
| KRATT PRIME development fork | `antonioportfelli-boop/KRATT-PRIME` | Main `2bb65273b3fd8603fc13fb7e3795a02548c53a46`; 290 tree entries; 113 ahead / 377 behind organization main; unique governance/adapters/evidence/security work; open draft PR stack | **FORK / DEVELOPMENT SOURCE** |
| FRAME.9 personal | `antonioportfelli-boop/FRAME.9` | Main `4fca91b73abdebf0c882266cd4877df4563b471c`; substantial Node/Rust implementation; PR #71 draft head `8339dee8c6c0c3d1ce0d6dffadeb1e08250a1134` | **DEVELOPMENT SOURCE** |
| FRAME.9 org placeholder | `3XTRINITY-CORPORATION-AND-SOFTWARE/FRAME.9` | Main `fe881dcd36270deb8464693d90d2151137167cac`; root has only `.gitignore`, `LICENSE`, `README.md` | **PLACEHOLDER** |
| Legacy FRAME.9 integration target | `3XTRINITY-CORPORATION/Frame.-9` | Main `c1aa6e27e4f0088af40915986e473805054e7e93`; 169 tree entries including `apps/control-center` and Android scaffold; Lovable server code hardcodes this repository; four historical Supabase snapshots point to this SHA | **DEVELOPMENT SOURCE (LEGACY / SEPARATE)** |
| STEEL application | `3XTRINITY-CORPORATION-AND-SOFTWARE/STEEL-3XTRINITY-CORPORATION-OFFICIAL-APP-` | Main `1da5fd84d9ebb0a796326e3453d052ca73bc7650`; substantive full application source | **ACTIVE SOURCE** |
| Personal STEEL-titled repo | `antonioportfelli-boop/STEEL-3XTRINITY-CORPORATION-OFFICIAL-APP-` | Main `b00c5f6d83b1c3e47d1244d9381620baa6bf3976`; README-only placeholder | **PLACEHOLDER** |
| STEEL candidate fork | `antonioportfelli-boop/main` | Fork of `3XTRINITY-CORPORATION-AND-SOFTWARE/main`, not a direct fork of the STEEL repo; comparison reports 18 ahead / 2 behind and 10 changed paths | **FORK / DEVELOPMENT SOURCE** |
| AURA visualizer | `3XTRINITY-CORPORATION-AND-SOFTWARE/AURA-3XTRINITY-CORPORATION-SOFTWARE-OFFICIAL-visualizer-programm` | Vite/React visualizer; bar/ring/wave/bloom visuals use simulated spectrum; AudioContext capability probe does not establish microphone/audio synchronization | **DEVELOPMENT SOURCE (SIMULATED VISUALIZER)** |
| STEEL-AURA-ULTIMA | `3XTRINITY-CORPORATION-AND-SOFTWARE/STEEL-AURA-ULTIMA` | Monorepo with `steel-core`, `aura-viz`, `sync-kernel`, media/memory bank packages, web/OS host and AURORA shell; AURORA README explicitly marks frequency bins, AURA sync, timeline/AI and banks as MOCK/placeholder | **DEVELOPMENT SOURCE** |
| GOLIATH OS | `tkynnap-creator/GOLIATH-OS` | Repository contains only `.env.example` and a minimal README | **PLACEHOLDER** |
| GOLIATH kernel package | `packages/goliath-kernel` in org KRATT PRIME | Rust/eBPF package and related workflows exist inside KRATT; this is not a complete standalone GOLIATH OS service | **DEVELOPMENT COMPONENT** |
| RIPPLE | `3XTRINITY-CORPORATION-AND-SOFTWARE/RIPPLE-3XTRINITY-CORPORATION-SOFTWARE-OFFICIAL-wake-canvas` | Small nested Vite app; canvas wake/signal animation is simulated, not evidence of networked agent or device messaging | **DEVELOPMENT SOURCE (MOCK DEMO)** |
| Lovable control plane | Project `559f12c2-8eb6-45a6-861b-e8d7ff6a0bf8` (“My Side Project”) | Published UI source commit `48c1e41c1a84bdf5e4d575afc63e75fa7182eab8`; Supabase database enabled; execution adapters remain partly unbound | **ACTIVE UI SOURCE / DEVELOPMENT CONTROL PLANE** |
| EdgeFlow / TRINITY EDGE standalone | No matching standalone repository confirmed in the searched organization and personal-account scopes | Lovable project registers EdgeFlow as `MOCK_DEMO`; no actual device/edge runtime was demonstrated | **UNKNOWN** |
| PANDORA standalone | No matching standalone repository confirmed in the searched organization and personal-account scopes | Lovable Supabase has a real append-only `pandora_ledger` table and server procedure, but the table has zero rows; UI finance sandbox is explicitly synthetic | **UNKNOWN / PARTIAL BACKEND IN LOVABLE** |
| Frame 3.9 Main Hub | `antonioportfelli-boop/Frame-3.9-Main-Hub` | Minimal repository with only README/license/gitignore-level content | **PLACEHOLDER** |

## High-risk source-identity findings

### KRATT PRIME
The organization and personal KRATT main branches have diverged by 113/377 commits. Their recursive trees share 194 paths, only 125 of which have identical blobs; 69 shared paths differ. The organization tree has 205 unique paths and the personal tree 96 unique paths. Do not merge or rebase the histories wholesale. See `docs/architecture/kratt-source-of-truth-reconciliation-2026-12-02.md`.

### FRAME.9
There are three separate GitHub repository identities, not two:
1. the personal FRAME.9 development source;
2. the three-file organization placeholder under `3XTRINITY-CORPORATION-AND-SOFTWARE`;
3. the legacy `3XTRINITY-CORPORATION/Frame.-9` repository referenced by Lovable server functions.

The personal FRAME.9 tree has 837 entries. The legacy `Frame.-9` tree has 169 entries. Only 10 paths overlap and only one overlapping blob is identical. GitHub did not return a cross-repository compare for these tips. Lovable's `src/lib/frame9.functions.ts` currently targets `3XTRINITY-CORPORATION/Frame.-9`; four historical database snapshots also point to that repository and SHA `c1aa6e27...`. This is a material integration-source decision that must be explicit.

### STEEL
The organization STEEL repo is the substantive application source. The personal STEEL-titled repository is a README-only placeholder. The personal `main` repo is a fork of the generic organization `main` repo, not a fork of the STEEL app. Its similarity is useful candidate evidence, not proof of canonical ownership.

## Operational truth labels

Use the following labels in all ecosystem UI and reports:
- **LIVE / VERIFIED** only when a real adapter and current provider evidence exist for the exact operation.
- **READY / CONFIGURED** only when required credentials, ownership, runtime provider and health checks are verified.
- **CONTRACT_ONLY** for interfaces without an operational executor.
- **MOCK / SYNTHETIC** for locally generated or simulated values.
- **NOT_CONFIGURED** for missing provider/credential/runtime binding.
- **UNKNOWN** when evidence is insufficient.

A row count, seeded agent slot, workflow pass, published website, or a component name is not an operational capability claim.

## Search coverage and limitations

The inventory was checked using explicit repository lookups and repository-name searches through the two currently connected GitHub account scopes. The repository-list operation did not provide a complete organization listing; therefore an absent EdgeFlow/TRINITY EDGE/PANDORA name is not evidence that no such repository exists anywhere. No new canonical repository was created.

## Next decisions

1. Assign an owner to each source row.
2. Confirm which FRAME.9 repository is intended for Lovable read-only integration.
3. Confirm whether the STEEL/AURA integration monorepo is a development harness or approved runtime package owner.
4. Locate or formally nominate the standalone EdgeFlow, TRINITY EDGE and PANDORA repositories if they exist.
5. Keep placeholders and mocks visibly separated from operational runtime services until tested adapters are bound.


## FRAME.9 legacy repository — deeper capability and security qualification

A subsequent source read of `3XTRINITY-CORPORATION/Frame.-9` confirms it is not merely an Android shell:
- Root package `frame-9-ai-gateway` is a Node 22 CommonJS Express service with `/ai/health`, `/ai/providers`, `/ai/chat`, `/ai/grok`, `/ai/chatgpt` and `/ai/compare` routes.
- It contains Grok/xAI and OpenAI provider modules plus a multi-model router. Their availability depends on server environment variables; this audit did not inspect secret values or test provider credentials, so external AI connectivity is **NOT VERIFIED**.
- Its root Node CI runs syntax checks and a small boot/API test set. This is not a full security or production-acceptance suite.
- A root AI validation workflow exists alongside an AI contribution/auto-merge workflow described in repository documentation. Any contribution workflow that can approve or merge changes requires separate permission/security review; do not rely on its README claims as runtime evidence.
- The root Express server currently mounts AI routes without an authentication middleware or request rate limit in the inspected `src/server.js` and `src/routes/aiRoutes.js`; it accepts JSON up to 10 MB and its error handler returns `err.message` to the client. Treat this API surface as **NOT SAFE FOR PUBLIC EXPOSURE** until authentication, per-user/provider rate limits, payload bounds, output/error redaction, usage limits and abuse controls are verified.
- The nested `apps/control-center` is a separate React/Vite + Express/Postgres vertical slice. It has bearer-session authentication, rate limiting, org roles, RLS-scoped DB access and read-only GitHub fetching, with separate web/RLS and Android CI. Its README explicitly states that sessions are in-memory (restart logs users out), org/member administration UI is incomplete, and the Lovable integration/database has not been applied.
- The nested control-center build is not the same service as the root AI Gateway. Do not silently combine their auth/session models or deployment configuration.

This strengthens the classification to **DEVELOPMENT SOURCE (MULTI-SURFACE)**, not an accepted canonical FRAME.9 runtime. Before any Lovable connector points here, the owner must decide whether to bind the root AI gateway, the nested control center, or a separately versioned service contract. Use a server-side adapter only; never place provider keys in browser code.
