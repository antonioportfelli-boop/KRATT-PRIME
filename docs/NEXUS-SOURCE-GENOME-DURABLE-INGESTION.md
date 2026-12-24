# NEXUS Source Genome — Durable Acquisition Receipt Intake

## Purpose

This change adds \`recordSourceGenomeReceipt(pool, receipt)\` to KRATT PRIME's NEXUS persistence layer. It accepts a completed source-acquisition receipt, recomputes its canonical manifest and snapshot identifiers, and stores the corresponding source-genome metadata in the existing append-only PostgreSQL ledger.

## Persisted data

The existing migrations \`0024_source_genome_ledger_v20.sql\` and \`0025_source_genome_revision_refs_v20.sql\` remain the schema authority. The new intake path stores repository identity, commit and tree identity, parent SHAs, observed refs, manifest digest, aggregate metrics, and one metadata row per file (path, Git blob SHA, SHA-256, byte length, language, classification, mode and line count).

**Raw source-file bytes are neither accepted nor stored by this function.** The function is a receipt validator and durable metadata intake path, not another source-acquisition adapter.

## Validation contract

The intake path fails closed on:
- receipt shape/schema mismatch and invalid normalized provider/repository identity;
- commit/tree/parent/ref hash shape errors, duplicate refs, unsorted refs, or default-branch-to-commit mismatch;
- duplicate, unsorted, unsafe, or malformed file metadata;
- Git object hash-format mismatch, invalid SHA-256, unsupported mode, invalid classification, or invalid byte/line metadata;
- reconstructed tree evidence that does not reconcile with the recorded tree SHA and complete entry counts;
- incomplete or contradictory byte-acquisition counters;
- branch/tag inventory disagreement with the complete revision ref set;
- metrics that do not exactly recompute from the manifest;
- canonical manifest SHA-256 or snapshot ID mismatch;
- receipt states that elevate runtime authority, dispatch, execution, settlement, or production admission.

## Tree and byte provenance

The current GOLIATH source receipt records that GitLab did not return the commit's root tree SHA in the commit response. The root tree SHA was reconstructed from the complete recursive tree entries and verified Git blob objects. This limitation is deliberately preserved in the stored provenance event: the reconstructed value is not relabelled as a provider-returned commit tree SHA.

The current receipt states that every blob in the selected main commit tree was fetched and its Git object hash checked, with a separate SHA-256 fingerprint computed for every file. The durable ledger stores those hashes and evidence counters, not the source bytes.

## Transaction and durability

A repository-scoped transaction advisory lock serializes receipt writes. The snapshot header, file metadata rows, and integrity event are committed atomically. Duplicate receipt ingestion is idempotent only when the persisted header, full file metadata set, and provenance event match the receipt exactly. Readback mismatches cause rollback. The existing database triggers continue to reject UPDATE, DELETE and TRUNCATE operations on the ledger tables.

## Verification

The dedicated workflow uses Node.js 22 and a disposable PostgreSQL 17.12 service. It exercises a synthetic, non-source 54-file receipt with 28 branch refs and two parent SHAs. The suite checks independent-pool readback, idempotent re-ingestion, manifest/tree tamper rejection, and append-only behavior. No private GOLIATH file path or source content is included in the repository test fixture.

A successful synthetic test proves the receipt-to-ledger persistence contract. It does **not** by itself persist or certify the actual private GOLIATH receipt. A separate controlled private-scope replay against the actual receipt is still required before its persistence state can be changed from \`NOT_PERSISTED\`.

## Trust boundary

This function validates internal receipt consistency. It does not independently authenticate the provider, re-fetch provider bytes, re-run the Git object hash checks, or issue a provider signature. Those controls belong to the authenticated upstream source-acquisition adapter. The stored event preserves the receipt's reported evidence so it can be audited without misrepresenting this boundary.

No production database is contacted. No main-branch mutation, merge, approval, deployment, release, credential/role change, or production admission is performed. \`runtimeAuthority=NONE\`; \`productionAdmission=DENY\`; human acceptance remains required.
