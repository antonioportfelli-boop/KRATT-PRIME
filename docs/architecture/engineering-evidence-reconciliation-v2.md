# Engineering evidence reconciliation v2

Port of the supplied offline reconciliation gate to the existing KRATT core Node test/runtime layout.

- Exact provider + repository ID + path + full ref + commit pins are required on both source sets.
- Candidate is an object containing provider, repositoryId, sourceCommit and must match a pin.
- Jobs must include provider, repositoryId, checkedOutCommit, gate, status, passedCount, failedCount, skippedCount, testCount. Counts must be safe nonnegative integers and sum to testCount.
- Edges point prerequisite -> dependent. Reject duplicate/unknown nodes and cycles. A deterministic order is not a proof of completed dependencies.
- Required gates and expected pins are trusted-host configuration, never selected by an agent or by the evidence issuer. The caller must independently authenticate provider records and resolve Git objects. Duplicate exact-head gate observations block; no implicit retry selection.
- RECORDS_MATCH means captured-record consistency only. Every response has admission DENY, productionAdmission DENY, providerAuthenticated false. No SLSA, phase acceptance or execution authorization is implied.

Breaking change from the Python helper: explicit expected sourceCommit and provider-bound job/candidate records are mandatory. Rebuild the manifest from provider observations instead of filling missing fields with guessed values.

Run: `node --test packages/kratt-core/test/sovereign-engineering-reconciliation.test.mjs` (also included in root npm test glob).
