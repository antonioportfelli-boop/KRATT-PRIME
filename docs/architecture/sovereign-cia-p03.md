# SOVEREIGN FABRIC P0.3 — cryptographic identity and authority proof

Scope: read-only candidate verification in KRATT core. Not a production trust store, autonomous authorization service or dispatch adapter. The existing policy and execution boundary remain authoritative. Every result has admission DENY.

## Composition
- Reuses contracts.mjs, policy.mjs, evidence-integrity.mjs, sovereign-release-preflight.mjs and PrimeStore.
- Host supplies an authenticated trust snapshot, durable minimum revision, canonical source pins, trusted clock, tenant, policy context, read-only action allowlist and compute ceiling. None may be obtained from request data. No production keys or approved source pins are provisioned here.
- Statements are Ed25519 signatures over the existing deterministic evidence encoding with a nested body and a domain/kind discriminator. Signature is canonical unpadded base64url. Version is sovereign-cia/v1. JSON packet is bounded to 256 KiB; this is not a cross-language canonicalization standard or a duplicate-key-rejecting JSON parser.
- Root ARHIDEKT grant to GOLIATH and optional one-hop delegation to source are bound to tenant, source/destination, both SHA pins, task digest, ID, capability, nonce, validity and parent digest. No wildcard scopes. Existing directed links constrain traffic.
- Independent CERBERUS, TÖEPÄRA and PANDORA signatures bind the exact envelope and policy context, evidence set and budget respectively. Actual existing evaluatePolicy must also return ALLOW; this still results in DENY for execution. No financial or external mutation authority.
- PrimeStore proof reservation is keyed by tenant/task ID, stable across key rotation. This is not atomic nonce consumption plus durable dispatch/outbox or a guarantee of exactly-once external effects. Use one authoritative journal; rollback resistance, cross-host database coordination, and durable trust revision are separate gates. Signed receipt verifies peer key, result digest and request; callers must use a host-originated proof, not wire-supplied proof fields.

## CIA package status (source scope)
| ID | Result |
|---|---|
| CIA-01 | Host-loaded component/key records constrained by existing component registry |
| CIA-02 | Ed25519 sign/verify and domain separation |
| CIA-03 | Immutable in-process public-key snapshot; host provisioning pending |
| CIA-04 | Root/GOLIATH/source request-bound hierarchy |
| CIA-05 | Exact-scope, time-bounded grants and parent digest |
| CIA-06 | Signed wrapper around existing task digest |
| CIA-07 | PrimeStore proof reservation; transactional dispatch replay open |
| CIA-08 | Snapshot revocation/rotation model and minimum-revision check; lifecycle persistence open |
| CIA-09 | Existing evaluatePolicy bridge plus signed policy context; independent CERBERUS runtime not connected |
| CIA-10 | Evidence shape, signed set and request binding; independent TÖEPÄRA runtime not connected |
| CIA-11 | Signed transport candidate proof; JACKBOT runtime composition not connected |
| CIA-12 | Always-DENY proof boundary; OMEGA lease/dispatch not connected |
| CIA-13 | Signed bounded compute budget; actual PANDORA reservation not verified |
| CIA-14 | Adversarial test suite |
| CIA-15 | Peer receipt and release-pin verification; real cross-repository transaction not run |

## Tests
node --test packages/kratt-core/test/sovereign-cia.test.mjs

npm test

Test fixtures use ephemeral Ed25519 keys, artificial pins and synthetic attestations. They are not production identities or evidence of a running independent component. No claim of full system integration or PostgreSQL restart. CI outcomes are recorded by remote runs, not predeclared here.

Base: 92d55b39ee334567eb6dd000922a68d2879f7eec. Existing NEXUS recovery PR #137 and authentic history remain unresolved. Never bypass ancestry or auto-merge.
