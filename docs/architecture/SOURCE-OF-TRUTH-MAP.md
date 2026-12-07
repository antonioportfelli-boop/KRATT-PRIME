# KRATT PRIME source-of-truth map

**Canonical repository: undecided.** The [machine-readable inventory](source-of-truth-map.json) compares two pinned Git trees. A missing path is not proof that the capability does not exist under another name. Dependencies describe compositional requirements, not production activation.

| Repository | Pinned revision | Verified CI |
|---|---|---|
| [Personal](https://github.com/antonioportfelli-boop/KRATT-PRIME/tree/f7177fa0ccffa0da7dbb66ad8da9c2b4ccecc146) | `main` / `f7177fa` | [CI 47815405350](https://github.com/antonioportfelli-boop/KRATT-PRIME/actions/runs/47815405350) passed; other push gates not established. |
| [Organization](https://github.com/3XTRINITY-CORPORATION-AND-SOFTWARE/KRATT-PRIME/tree/e0f1510e4aec2c2437404b7c88030a189fb5a340) | `main` / `e0f1510` | [CI 46233431476](https://github.com/3XTRINITY-CORPORATION-AND-SOFTWARE/KRATT-PRIME/actions/runs/46233431476) failed install. [KRATT PRIME CI 46233431446](https://github.com/3XTRINITY-CORPORATION-AND-SOFTWARE/KRATT-PRIME/actions/runs/46233431446) failed contract tests and app dependency installation. |

The task contract exports the same version, but its bytes differ. The two PrimeStores and PostgreSQL outbox implementations also differ. Do not substitute one into the other without persisted-format and behavior tests. Two selected evidence and lease blobs are identical; their injected dependencies and runtime behavior are not proven equivalent. AURA application blobs differ. Console and the mapped JACKBOT implementations are personal-only at these exact paths. An identical GOLIATH Cargo manifest does not prove full kernel equivalence.

[Draft #102](https://github.com/antonioportfelli-boop/KRATT-PRIME/pull/102) starts from the current personal main; do not stack stale #98. The initial #102 CI merge tree matched its head tree. The gated OpenAI candidate #100 includes #99 and does not verify a live host. Do not merge both. #101 is a separate readiness register; it is not an activation attestation. The earlier Netlify API upload still has no verified Git provenance.

## Promotion order

1. Agree component maintainers and nominate component-level sources, not a single canonical repository by default.
2. Prove shared contract compatibility, then persisted formats, leases and evidence behavior. Repair organization CI independently.
3. Review JACKBOT in a single-owner test and pin stable producer evidence for replay before connecting anything. Establish independent outcome verification and a durable budget fence before inference.
4. Review product shells independently. Require a commit-bound artifact, preview, rollback reference and explicit release approval.
