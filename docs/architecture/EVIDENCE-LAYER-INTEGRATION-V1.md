# Evidence-layer integration boundary v1

The organization repository remains the source of truth for the current runtime and policy composition. Imported evidence components are additive primitives; they do not replace or fork the authorization engine.

## Trust layers

1. Source envelopes are schema-validated and immutable.
2. Canonical digests detect content mutation.
3. A trusted verifier must prove source identity and evidence provenance.
4. Request-bound approvals bind actor, agent, provider, operation, target, scope, expiry and nonce.
5. The existing organization `evaluatePolicy` and authorized-dispatch path remains the sole authorization decision point.
6. Runtime execution may only happen through a separately reviewed governed-execution component with durable audit and fenced leases.

No layer can promote itself to a higher trust level.

## Imported components

| Component | Responsibility | Remaining production requirement |
|---|---|---|
| `approval-evidence.mjs` | Normalize and verify request-bound approval envelopes | Inject real signature/key-status verifier and durable atomic replay/revocation store |
| `evidence-integrity.mjs` | Canonical evidence serialization and SHA-256 integrity digest | Add trusted issuer signatures and timestamp provenance where required |
| `fabric-event.mjs` | Closed-schema Fabric event validation | Bind to durable event journal and authenticated producer identity |
| `integration-capability-registry.mjs` | Intersect principal, agent and connector scopes; fail closed | Supply server-derived identity and trusted approvals |
| `integration-registry.mjs` | Govern integration lifecycle and read/write scope | Bind state changes to verified host administration |
| `knowledge-segmentation.mjs` | Deterministic text segmentation with source offsets | Add separately evaluated retrieval/semantic indexing |
| `semantic-integrity.mjs` | Semantic comparison, preflight/postflight and Meridian-chain utilities | Treat as review evidence only; never as a truth oracle or authorization grant |

## Deferred component

`packages/kratt-runtime/src/governed-execution.mjs` is intentionally not imported in this increment. It is coupled to source versions of contracts, policy, construction execution ledger, durable evidence and worker lease coordinator. It needs an explicit anti-corruption adapter and tests for task digest, approval consumption, evidence provenance, lease acquisition, cancellation fencing and replay against organization versions.

## Status vocabulary

- `CONFIGURED`: settings exist, not proof of live connectivity.
- `OBSERVED`: a source returned data, not proof of correctness.
- `VERIFIED`: a defined independent check passed for a precise artifact and SHA.
- `BLOCKED`: a required key, verifier, external service or evidence item is missing.
- `UNBOUND`: no implemented server-side route or composition binds the UI action to a service.

No UI or agent may promote a state without a source artifact and a reproducible check.

## Release status

This document specifies the integration boundary and remaining gates. It does not certify production readiness.