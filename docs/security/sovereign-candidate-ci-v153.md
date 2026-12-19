# V15.3 candidate CI evidence gate (partial)
This host-only primitive extends the existing CI provenance checker rather
than introducing a second cryptographic protocol. It observes one GitHub
workflow run and attempt, validates the existing RS256 OIDC claims with a
host-enrolled key, independently reads the provider's source tree and
compares its run artifact metadata to the supplied archive bytes. It binds
the observation to the host-owned candidate manifest digest, tenant, policy
revision and expiry. It rechecks current policy and key after provider I/O.
If the host lacks a current verified policy and trust anchor, it fails closed.

A CI run and an archive digest are not an independent rebuild, an in-toto
statement, a verified test report, or proof of which process produced an
artifact. The job is checked independently within the run attempt; the
artifact metadata is run-scoped. No live OIDC/Actions artifact flow was
executed by these fixture tests. No admission or runtime authority is granted.

## Stage-zero reuse inventory
- Graphs and candidate nomination: function-graph.mjs and
  verified-candidate-admission.mjs bind registry/tenant/policy and recompute
  graph and estimate, but return GRAPH_VALIDATED only.
- Source: source-attestation.mjs and sovereign-crf-checkout.mjs compose the
  signed CRF scope with local Git and independent provider source bytes.
  Not independently proven in a live candidate workflow.
- Builds and execution observation: sovereign-crf-build-provenance.mjs
  authenticates a distinct signed build claim; sovereign-ci-provenance.mjs
  verifies provider run/attempt/receipt bindings. Existing tests use TW4
  controlled fixtures. The new API adds a host policy and exact tree binding;
  it does not replace these verifiers or join the full candidate tuple.
- Approval: approval-evidence.mjs verifies existing request-bound approval
  contracts; no authenticated candidate operator or persistence integration
  was added here.
- Durability: sovereign-nonce-ledger.mjs and migration 0013 provide a
  tenant-scoped nonce table and guarded transitions. Existing sandbox
  authorization is separate; an atomic candidate admission transaction,
  receipt, cancellation and COMMIT recovery require a single transaction
  owner and dedicated integration tests. No new DB writes or migrations.
