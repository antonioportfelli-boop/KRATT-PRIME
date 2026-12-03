# PR stack reconciliation — Hardware Runtime v0.2.1

**Observed:** 2026-12-03  
**Repository:** `antonioportfelli-boop/KRATT-PRIME`

## Root cause verified

PR #12 was opened against the roadmap branch lineage merged by PR #7. PR #7 is already closed and merged; its merge commit is `1432a178162bb2661c32c1b0026d1b47da419541`, matching the historical base SHA retained by PR #12.

PR #12's head is `1b136023a238522c2cad40945ed6f2c2d96c7659`. At the time of reconciliation GitHub reported:
- `mergeable=false`
- `mergeable_state=dirty`
- `rebaseable=false`
- 48 commits ahead and 349 commits behind current main

Its checks passing did not remove the branch divergence or merge conflicts.

## Safe repair strategy

A clean successor branch was created from the then-current main `65de35bab758e52c2afb3884204b964e30320162`:
`feature/kratt-5x-runtime-v3-reconciled-2026-12-03`

The successor restores missing 5x runtime modules and contract tests without force-pushing, rebasing or merging PR #12. Current main versions of `PrimeStore`, contracts, Linux diagnostics, hardware contracts, package manifests, GOLIATH Rust code and orchestration services are preserved rather than replaced with older PR snapshots.

## Targeted reconciliations

- hardware route snapshot revalidation,
- unknown netctl activity as a review blocker,
- strict SHA-256 digest coverage,
- exact source-revision workflow evidence,
- isolated Linux diagnostics failures,
- explicit Node 22 tests for the 5x runtime.

## Merge safety

PR #12 remains historical until a successor PR is created and its exact-head checks pass. No merge, automatic merge, main write, force-push, production deployment, role change or secret operation is performed by this remediation. After a verified successor is available, the stale PR #12 can be closed as superseded while retaining its history.


## Additional recovery corrections — 2026-12-03

The reviewed successor was further hardened before merge consideration:
- GOLIATH validates proposed resonance score and vortex impact for finite numeric results before mutating stored state. Regression tests cover pressure overflow, configuration changes that would overflow an existing score, and vortex-impact overflow.
- PrimeStore retains its current path-level writer lock and hash-chain validation; before a new append it inserts a newline separator when the existing final record is valid but lacks its newline. Regression tests cover restart recovery and concurrent writer instances.
- These additions were tested at the updated successor head; they do not enable XDP/eBPF compilation, attachment or network changes.
