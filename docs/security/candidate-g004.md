# V15.3 admission assurance

This opt-in sandbox library supersedes the write profile in candidate-admission-v153.md. Keep the old document for historical v1 readback. No HTTP route or approved enrollment ships here. No release, execution, dispatch, production or financial grant is created.

## Host contract

Use the existing immutable CRF registry and CIA key store. Only accept the three nomination strings from a candidate. Keep readers, keys, pool, policy, minimum epoch and checkpoint source in trusted host configuration. A registry may select one direct root-level ESM module with one integer output under contract version 1. Unknown requirements, reusable workflow claims, package conditions, imports and other export forms are refused. Source-only attestations remain unchanged.

Measure one canonical single-member STORE ZIP. Compare identity, source, dependency lock, resolved inventory, recipe, toolchain, runner, suite revision, harness, command, test IDs, logs and result bytes. Verify the separately enrolled GENESIS and RÄSTIK statements over the same report and demand an additional TÖEPÄRA job-output statement. GitHub still supplies a run archive. The observer must measure the job output independently. This repository does not provide that live observer, actual enrolled isolated workers or a signing endpoint. The fixed test fixture uses Python ZIP construction and a separate permission-restricted Node child with a literal allowlist. These processes and test keys share one host and operator.

Issue and bind the signed sovereign-nonce-v1 through the existing ledger. Call review with that bound nonce. The human signing client must independently recompute the nonce digest, tuple digest and evidence binding, authenticate the displayed fields, and sign candidate-admission-approval-v1 with a distinct enrolled key before the displayed expiry. No chat confirmation, PR approval, test key or generic permission qualifies. No human presence service is available here.

## Database

Use a dedicated empty private schema. Apply 0005, 0010 through 0013, 0022 and 0023 in order. Keep settlement delivery and leased runtime journals in their own schema. Use a fixed private search path, prohibit untrusted DDL and TEMP objects, and keep administrator credentials separate. Before upgrade, explicitly expire or revoke open legacy grants. Preserve all terminal tombstones and earlier receipts. No automatic database migration or downgrade is installed.

Provision one tenant policy and one empty OMEGA head with a unique mapping in candidate_ledger. The 512-entry limit remains enforced. Bind distinct non-owner CRF proof_writer and verifier logins. Exact test grants appear in candidate-admission.test.mjs. The writer can move the head and insert immutable audit effects. A compromised writer remains a risk to data availability. The separate verification connection checks the chain, signed evidence commitments and issuer before accepting history. Neither ordinary login may provision policy or epoch.

Each change of registry, trust roots, revocations or source authority must first advance the authoritative policy row, including appropriate floors, under the same locking protocol. A host-only cache change cannot order another process. Receipt time records a transaction decision. PostgreSQL assigns the transaction ID. The physical commit time is unknown. Nonce consumption and event insertion use the same connection. A trigger creates one non-deliverable outbox reference, with deferred inverse checks. There is no atomicity across databases.

Use submit for idempotent outcomes. Legacy admit keeps its DENY replay status. After uncertain COMMIT use recover with the same nonce and approval. Do not submit replacement writes or issue a new nonce. A missing row or unavailable primary remains uncertain. Finalization first reads committed state as the verifier. Concurrent calls can contact the signer more than once. Require idempotent signing by receipt digest. Only one signature row persists. Use a pinned archival CIA snapshot for historical validation and a distinct current host for fresh eligibility. Both paths share CIA and OMEGA libraries. The verifier cannot reproduce expired external provider observations from hashes alone.

## Recovery boundary

Any new server boot quarantines admission. Keep candidate_epoch empty until an independent authority proves the latest ledger and nonce frontier, reconciles all committed outcomes, invalidates uncertain open challenges and authorizes the new epoch. Reject checkpoints with stale sequence, wrong chain head, stale nonce commitment or expiry. After each commit an external service must independently advance the checkpoint before further admissions. A signature on an old matching database snapshot cannot prove that the snapshot is latest. No resume endpoint, external retention provider or automatic acceptance is implemented.

Run npm ci, npm test, npm run typecheck and npm run build on Node 22. Use a private loopback PostgreSQL 17 cluster named kratt_inference_test via the existing test variable. Run node --test packages/kratt-orchestrator/test/candidate-*.test.mjs and require zero skips. No test fixtures may be used for live enrollment. Disable the host write path to roll back. Retain all audit and replay rows.
