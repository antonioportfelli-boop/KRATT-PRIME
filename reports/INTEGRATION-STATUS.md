# Integration status

Date: 2026-11-29

## KRATT PRIME core

PASS for the repaired isolated branch: core contracts, policy and trusted-context validators, semantic integrity, PostgreSQL outbox contracts, test suite and Vite build pass in GitHub Actions.

## STEEL

Existing STEEL repo: 3XTRINITY-CORPORATION-AND-SOFTWARE/STEEL-3XTRINITY-CORPORATION-OFFICIAL-APP-
Audited branch: feat/kratt-dual-ai-wave444
Audited SHA: ad7b347d4c7f89140acd1c20137aecbe60fbc141

The existing factory protocol uses a single declarative TypeScript schema source and generated JSON Schema. KRATT already has packages/kratt-core/src/steel-factory-protocol-adapter.mjs and tests. The adapter maps task envelopes to KRATT task contracts and requires independent receipt verification. Its tests are included in the 367-test green suite.

Remaining STEEL integration: carry a transport correlation/trace context, verify cancellation and timeout propagation, prove replay/idempotency behavior end to end, and reconcile evidence-bundle semantics without treating a STEEL receipt flag as trusted evidence. No STEEL files were modified.

## Wave 8 / OpenAI / Telegram

A real staging-only Wave 8 server and Telegram ingestion connector exist. Configuration requires Telegram credentials, PostgreSQL, OpenAI key/model and explicit consent before Telegram text is sent to OpenAI. Source hosts are allowlisted. Webhook writes and migration application are separate opt-ins. This is not equivalent to a generic OpenAI/xAI/Grok adapter runtime.

## Other runtime services

A generic 3XT adapter contract, process-memory AgentRegistry, trusted authorization runtime and Fabric event-envelope validator exist. Fabric envelope validation itself does not authenticate a producer, grant authority or persist events. A durable unified skill registry and event bus were not found under the audited branch paths.

## Operator console / Forge

The KRATT PRIME Console README describes a local development-only preview with synthetic records, no active remote connectors and no external writes. Forge Control Desk Wave 5 is documented as an implementation contract; its feature branch is 103 commits behind main. A live authenticated Control Desk and executable Forge inspect/propose/approve/apply/verify surface were not verified.

## Provider readiness

A generic adapter contract and Wave 8 OpenAI text parser exist. No independently verifiable normalized xAI/Grok provider adapter, stream/cancel implementation or shared provider health/rate-limit contract was found in this audit. Provider runtime remains BLOCKED.
