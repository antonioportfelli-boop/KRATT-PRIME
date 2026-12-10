# OMEGA cognition adapter — incremental closure

Baseline: 3ee939d02b5f588d06d07ea4590699f286a50da8 (#124 merge).
Status: PARTIAL; source implementation only until exact-head tests complete.

## Contract
Host-owned source commit, principal, policy version, capability allowlist, compute limit
and Ed25519 evidence trust. The bridge prepares actual OMEGA task envelopes using
the existing kernel and typed DAG registry. It checks required child capabilities,
duplicate task and idempotency identities, resource cost and deterministic ranking.
Priority is caller preference, not a measured utility. No automatic dispatch:
a separate authorized runtime must execute the chosen task.

Observation checks the plan against its current host scope and uses the existing
Phase III offline verifier, binding the receipt to the selected task, request digest
and source revision. It returns a digest-bound read-only observation. It does not
prove semantic correctness independently, persist memory, authorize operations,
reserve resources or call a provider. No remote identity is inferred.

## Adapter boundaries
| Target | Direction | Status |
|---|---|---|
| OMEGA task preparation | local proposal to validated envelope | CONFIRMED_IN_SOURCE |
| Local GENESIS capability registry and typed DAG | local manifest/cost and child scope | CONFIRMED_IN_SOURCE |
| Existing Phase III evidence verifier | local receipt to observation | CONFIRMED_IN_SOURCE |
| External GENESIS FACTORY | not enabled | NOT_CONNECTED |
| TALMUD ENGINE | canonical source/contract not established | BLOCKED |
| V=S:T | rate capability reused locally; no claim of a separate official symbolic engine | DOCUMENTED_ONLY |
| CERBERUS / PANDORA / TÖEPÄRA / GOLIATH | no authenticated remote integration | NOT_CONNECTED |

No schema changes or historical evidence edits. No changes to #125 or #126.
Test: npm test (includes omega-cognition-bridge.test.mjs). Do not promote readiness
until exact-head CI and review. No production, live funds or provider calls.
