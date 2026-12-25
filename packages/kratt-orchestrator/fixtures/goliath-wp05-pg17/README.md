# GOLIATH WP05 PostgreSQL 17.12 source snapshot

This JSON bundle contains a byte-exact snapshot of the GOLIATH OS GitLab WP-05 SQL source used by the source GitLab CI job.

- Source project: `goliath-os1/goliath-os` (ID `86121543`)
- Source branch: `work/v25.6/wp05-authenticated-caller-revocation-20261225`
- Source commit: `6550cfbddd4a541385a33e71e45dfed5d598b61a`
- Source of truth: GitLab candidate branch, never this snapshot.
- Validation and extraction: `node scripts/verify-goliath-wp05-snapshot.mjs`

GitHub Actions extracts the pinned source snapshot and executes the same disposable PostgreSQL 17.12 migration and SQL test sequence as the source GitLab pipeline. The verifier computes per-file SHA-256 values and emits an aggregate SHA-256 attestation.

This is a test relay for GitLab runner quota outages. It does not merge or publish GitLab code, write to a production database, or transfer runtime authority.
