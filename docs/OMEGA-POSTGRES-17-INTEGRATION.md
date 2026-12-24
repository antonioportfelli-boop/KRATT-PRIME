# OMEGA PostgreSQL 17.12 integration evidence

## Purpose

This CI gate runs the existing KRATT PRIME OMEGA PostgreSQL integration suite against an ephemeral PostgreSQL **17.12** service. It closes the gap between a test file that is present in the repository and a test that is actually executed against a live database in CI.

## Source and test contract

- Repository: `antonioportfelli-boop/KRATT-PRIME`.
- Required runtime: Node.js 22.
- PostgreSQL driver: repository-pinned `pg@8.23.1`, installed through `npm ci`.
- Test entry: `packages/kratt-orchestrator/test/integration/omega-postgres.test.mjs`.
- Journal implementation: `packages/kratt-core/src/postgres-omega-journal.mjs`.
- Journal migration: `packages/kratt-core/migrations/0005_omega_postgres_journal.sql`.

The existing integration fixture reads `KRATT_INFERENCE_TEST_DATABASE_URL`, requires the loopback host `127.0.0.1`, database name `kratt_inference_test`, and creates random `test_<uuid>` schemas. Each test owns and drops its schema during teardown. The workflow supplies only an ephemeral GitHub Actions service database and no production connection.

## CI controls

The dedicated workflow:

1. Checks the Node 22 engine range, lockfile synchronization and the pinned PostgreSQL driver version.
2. Starts the official `postgres:17.12` service with local-only test credentials.
3. Queries `server_version` and fails unless the server reports exactly `17.12`.
4. Runs the standard KRATT test suite, typecheck and build on Node 22.
5. Runs the existing live OMEGA/PostgreSQL integration file with `KRATT_INFERENCE_TEST_DATABASE_URL` set.
6. Retains TAP output and a machine-readable run record containing the exact source SHA, run ID/attempt, runner, Node version, observed database version, test-output digest and explicit non-production authority fields.

The eight integration cases include durable journal persistence and reopen checks, competing owners, uncertain COMMIT acknowledgement recovery, unprovisioned journal fail-closed behavior, interrupted-claim recovery, corruption detection and local Phase II/III gateway and attestation checks. CI parses the TAP summary and requires exactly eight executed, eight passed, zero failed, zero skipped and zero TODO cases. Those assertions are sandbox fixtures; a green test does not certify external multi-host trust or production connectivity.

## Important reconciliation note

Older open KRATT proposals remain separate review candidates. The earlier Wave 2 proposal references PostgreSQL 16, which does not satisfy this repository's pinned PostgreSQL 17.12 target. Broad W03/DRC proposals contain separate sandbox assumptions and overlapping changes; they were not copied or merged into this focused CI proof.

This branch adds only the dedicated workflow and this evidence note. It does not import pending runtime migrations, alter the production schema, or grant database privileges.

## Evidence and admission boundary

A green workflow proves that the exact tested commit passed this disposable PostgreSQL 17.12 test job. It is not proof of production database readiness, multi-region failover, backup/restore acceptance, operational monitoring, real credentials or authorized runtime execution.

- `production_database_used = false`
- `production_write_authority = false`
- `runtimeAuthority = NONE`
- `productionAdmission = DENY`

The workflow creates inspectable test artifacts with 30-day retention. Human review remains required before any later integration or admission decision.
