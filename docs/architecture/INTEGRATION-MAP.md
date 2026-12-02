# KRATT PRIME integration map

Status: verified implementation map as of 2026-11-29. This file distinguishes implemented code from planned integration.

## Implemented paths

1. Core governance: task contracts, evaluatePolicy, trusted authorization runtime composition root, request-bound approval checks and fail-closed trusted context validation.
2. Evidence and semantics: semantic integrity/morphosis modules, source capture and evidence contracts. Validation and provenance remain separate from producer authentication.
3. Persistence: PostgreSQL outbox and competitive snapshot store modules. Contract tests pass; a real PostgreSQL service was not attached to the latest CI run.
4. Wave 8 ingestion: staging-only Telegram webhook, Telegram source verification, OpenAI parsing under explicit consent, allowlisted external source capture, PostgreSQL storage.
5. STEEL: TaskEnvelope/ActionReceipt through the existing KRATT STEEL factory protocol adapter; independent receipt verification is required.
6. UI: separate local-first KRATT PRIME Console and same-origin loopback API. It is explicitly a synthetic demonstration, not a live provider/repository control surface.
7. Netlify: kratt-fabric production project is deployed, but the latest deploy was uploaded via API with no Git commit or branch metadata; it is not proven to be built from this GitHub repository.

## Contracts and boundaries

- READ and WRITE are distinct operation classes.
- Agent registry inspection does not grant repository or provider authority.
- Fabric event-envelope validation does not authenticate producer identity, authorize side effects or persist events.
- A STEEL ActionReceipt is not a KRATT authorization artifact.
- OpenAI Telegram parsing is a Wave 8 staging-specific path, not a general multi-provider interface.

## Not established

No durable skill-registry + event-bus orchestration wiring, live authenticated Forge Control Desk, xAI/Grok normalized adapter, or proven Netlify-to-GitHub deployment binding was verified.
