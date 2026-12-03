# 3XTRINITY ecosystem integration architecture — refreshed 2026-12-03

## Authority and system boundaries

| System | Owns | Does not own | Current source boundary |
|---|---|---|---|
| KRATT PRIME | Central task envelope, principal and tenant trust, policy, request-bound approval, capability evaluation, durable intent/outbox, worker lifecycle and evidence | Customer portal UX or provider credentials in browser code | Personal fork and organization repository are divergent; canonical owner decision remains open |
| KRATT FABRIC / My Side Project | Customer control plane, module navigation, user workflows and presentation of server-returned status/evidence | Authorization truth, provider secrets, tenant isolation decisions or write permission | GitLab `ARHIDEKT/my-side-project`, protected main |
| FRAME.9 | Runtime and module-execution surface | Independent authorization authority | Separate GitHub repository |
| GOLIATH OS | Host operational intelligence, network and privacy-aware diagnostics | Independent privileged execution authority | Separate private GitLab repository |
| STEEL | Music production, audio engine and studio experience | Central KRATT authorization | Organization GitHub repository |
| CERBERUS | Trust/decision subsystem and receipts within the STEEL source boundary | A competing policy authority | `cerberus/` in STEEL |
| AURA | Visualizer and visual-presence experience | Claims of live device/audio sync without measured source data | Independent AURA repository plus embedded AURA source copies requiring reconciliation |
| PANDORA | Finance sandbox and ledger UX/data contracts | Real money movement or bank execution | Module within My Side Project; migration 0010 present |
| TRINITY EDGE / EdgeFlow | Edge UI/engine and device contract direction | Privileged hardware execution without separate authorization | EdgeFlow source within My Side Project; live device link unverified |
| SIPA-11 / SMF-01 / MÕTLEMINE | Semantic integrity, transformation and reasoning components | Independent external-write authority | Source paths in personal KRATT tree |
| CHIRO-X / ARTHAUSE | Multimodal interpretation and hardware-aware output pipeline | Independent privileged execution | Source paths in organization KRATT tree |
| NNN | Evidence-driven information/news intelligence | Unsupported claims of implemented product status | Repository and executable implementation NOT_VERIFIED |

## Reuse existing KRATT execution contracts

The personal KRATT source contains adapter contracts, integration registry, capability registry, request canonicalization, approval evidence, evidence integrity, durable stores and the Wave 7 governed HTTP bridge. PR #78 remains Draft; code and tests in a feature branch do not prove host credential composition or live external execution.

The provider contract remains GET-only. GitLab and TinyFish Streamable HTTP MCP transports use POST and are inventoried as blocked under the current Wave 7 transport policy. Do not restore direct HTTP POST invocation or route around the registry.

The local KRATT Console server is a loopback-only development surface. Its health response explicitly reports no external connections and no external writes; it is not a live provider observatory.

## Verified customer-application facts

The GitLab customer app contains server/client KRATT modules, the PANDORA route and ledger migration, FRAME.9 UI routes, and EdgeFlow code. Presence is not proof of RLS isolation, cross-tenant security, live runtime status or connected hardware.

Supabase RLS and tenant isolation remain unverified. The customer UI must derive status from actual KRATT server evidence and distinguish DEMO, NOT_CONNECTED, UNKNOWN, CONNECTED_UNVERIFIED, AUTHENTICATED, VERIFIED_READ_ONLY, BLOCKED and ERROR. Local flags must not upgrade provider state.

## Security and operational boundaries

- Provider origins, methods, capability IDs and permission levels remain server-defined.
- Client-provided tenant IDs, roles, verified flags, URLs and approval booleans cannot establish trust.
- Persist request correlation, evidence references and redacted normalized outcomes.
- All external writes remain denied.
- No production DB migrations, deploys, secret rotations, privileged host actions or financial transactions are performed in this development pass.
- A stale, mocked or previously catalogued provider status cannot be promoted to live verification.

## Dependency order

1. Resolve P0 source and ownership conflicts without merging divergent histories.
2. Remediate dependencies and credential hygiene with clean install and exact-head CI evidence.
3. Complete Wave 7 authorization, legacy bypass review, and real PostgreSQL 16 validation.
4. Compose narrow host credentials and prove at least one authenticated GitHub GET through KRATT.
5. Implement Fabric RLS and actual server-backed read-only status.
6. Validate FRAME.9/GOLIATH and then creative, semantic and multimodal modules independently.
7. Complete Signal-to-Evidence with human review and source traceability.
