# ARCHIDECT OpenAI boundary — implementation and activation gates

Baseline: personal KRATT PRIME main 31dea6617c346596626369bafd54205763e97f4e. This is a draft integration, not source promotion or a production activation.

- New server-side proposal boundary in packages/kratt-orchestrator/src/openai-proposal-boundary.mjs.
- Fixed Responses API endpoint; no tools, redirects, automatic retries or provider-side storage request.
- Host-configured model allowlist, bounded input/output and per-instance call count.
- An independent host verifier must approve the exact request digest, expiry and unique grant ID. The model cannot issue authority.
- Every successful result is PROPOSAL_ONLY with a digest-bound receipt and usage. No automatic execution or persistent journal write.
- No API key in source, frontend, CI or fixtures. Host secret manager supplies resolveKey, normally from OPENAI_API_KEY. Never expose a key to browser code.
- store:false is not a guarantee of zero provider retention. Redaction, approved data classification, residency and organization controls must be handled before sending.
- Process-local budget and replay tracking are NOT a durable or multi-worker spend cap. Before activation, implement durable transactional reservations, independently verified principal/agent/task scopes, cumulative cost limits, approval revocation, provider retention review, and audit receipt persistence. Provider requests may cost money even on timeout or a blocked output.
- Existing NX-BRIDGE mock and JACKBOT read-only source rules remain unchanged. No connector activation, policy bypass, live finance or automatic code changes.
- Test: node --test packages/kratt-orchestrator/test/openai-proposal-boundary.test.mjs. Tests use injected fake transport only.
- Follow-up: verify exact-HEAD CI; fix FRAME.9 failing CI; resolve personal/organization KRATT source parity; classify STEEL/AURA duplicates; bind GOLIATH bridge via explicit approved source; integrate independent TOEPARA/CERBERUS verification before any action; deploy only after authenticated transport and external audit.
