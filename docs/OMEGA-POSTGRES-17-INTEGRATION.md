# OMEGA + NEXUS PostgreSQL 17.12 integration evidence

## Purpose

This CI gate executes both the existing OMEGA durable journal suite and the existing NEXUS source-genome append-only ledger test against one ephemeral PostgreSQL **17.12** service. It closes the gap between test files present in the repository and those actually executed on the pinned database version.

## Source and test contract

- Repository: `antonioportfelli-boop/KRATT-PRIME`.
- Required runtime: Node.js 22.
- PostgreSQL driver: repository-pinned `pg@8.23.1`, installed through `npm ci`.
- Database image: `postgres:17.12`, verified through live `server_version`.
- OMEGA test: `packages/kratt-orchestrator/test/integration/omega-postgres.test.mjs`.
- OMEGA journal implementation/migration: `packages/kratt-core/src/postgres-omega-journal.mjs`, `0005_omega_postgres_journal.sql`.
- NEXUS test: `packages/kratt-orchestrator/test/source-genome-postgres-v20.test.mjs`.
- NEXUS implementation: `packages/kratt-orchestrator/src/nexus/source-genome-ledger-v20.mjs`.
- NEXUS migrations: `0024_source_genome_ledger_v20.sql`, `0025_source_genome_revision_refs_v20.sql`.

The existing fixture reads `KRATT_INFERENCE_TEST_DATABASE_URL`, requires the loopback host `127.0.0.1` and database name `kratt_inference_test`, and creates random `test_<uuid>` schemas. Each test owns and drops its schema during teardown. The workflow supplies only an ephemeral GitHub Actions service database and no production connection.

## CI controls

The dedicated workflow:

1. Checks the Node 22 engine range, lockfile synchronization and the pinned PostgreSQL driver version.
2. Starts the official `postgres:17.12` service with local-only test credentials and verifies the live server version.
3. Runs the standard KRATT contract suite, typecheck and build on Node 22.
4. Runs the OMEGA journal integration suite with a live disposable PostgreSQL connection.
5. Runs the NEXUS source-genome persistence test against that same PostgreSQL 17.12 service; the normal `npm test` discovery pass alone is not counted because it skips this database-dependent test without the database URL.
6. Requires exactly eight OMEGA cases (8 passed, 0 failed, 0 skipped, 0 TODO) and exactly two NEXUS source-genome database cases (2 passed, 0 failed, 0 skipped, 0 TODO).
7. Retains separate TAP outputs, observed database version, exact commit/run identity and SHA-256 digests of the migration, ledger implementation, integration test and reports.

## NEXUS assertions

The NEXUS PostgreSQL test applies migrations 0024 and 0025 inside an isolated schema and verifies:

- source snapshot and file manifest persistence;
- revision parent SHAs and observed refs persisted in JSONB;
- repeat ingestion is idempotent and produces one snapshot;
- snapshot UPDATE and file DELETE are rejected by the append-only triggers;
- integrity-event TRUNCATE is denied;
- final snapshot cardinality remains one.

It persists source metadata and digests only. The migration explicitly documents that source file contents are not stored in the ledger. This proves the existing NEXUS schema/ledger path on the pinned disposable database; it does not claim that a complete production repository archive has been acquired.

## Interpretation boundary

A green workflow proves that the exact tested commit passed these OMEGA and NEXUS integration assertions against the recorded disposable PostgreSQL 17.12 service. It is not proof of production database readiness, multi-region failover, backup/restore acceptance, operational monitoring, real credentials or authorized runtime execution.

- `production_database_used = false`
- `production_write_authority = false`
- `runtimeAuthority = NONE`
- `productionAdmission = DENY`

The workflow creates inspectable test artifacts with 30-day retention. Human review remains required before any later integration or admission decision.

## Exact candidate binding

For pull-request events, the workflow explicitly checks out `github.event.pull_request.head.sha`, not GitHub's synthetic `refs/pull/<number>/merge` commit. The evidence writer independently runs `git rev-parse HEAD`, requires it to equal the PR head SHA, and records the exact checked-out commit as `commit_sha` and `candidate_head_sha`. The synthetic/event SHA is recorded separately as `github_event_sha`; it is never substituted for the candidate source identity.

The first successful integration proof (run 51653125250) was a push event and therefore used the branch head SHA directly. The first combined OMEGA+NEXUS PR run (run 51661498546) passed all nine database cases, but its original v1 evidence identified the GitHub-generated PR merge commit in `commit_sha`. That artifact is retained as historical execution evidence but is not treated as an exact source-head attestation. The v2 workflow corrects this by checking out and validating the explicit PR head before the next database evidence run.

## Concurrent idempotency acceptance

The NEXUS database integration now has two separate cases. The second runs two `recordSourceGenomeSnapshot` calls concurrently for the same repository/commit/tree/manifest identity. Both calls must return the same snapshot ID, exactly one transaction must report `idempotent=false`, the other must report `idempotent=true`, and the committed database must contain exactly one snapshot, two file rows and one integrity event. This exercises the repository-scoped advisory transaction lock and the unique snapshot identity under concurrent use, not merely a sequential retry.
