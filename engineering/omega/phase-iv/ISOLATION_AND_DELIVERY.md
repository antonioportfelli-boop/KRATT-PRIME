# OMEGA IV: PostgreSQL role isolation and durable local delivery

**Scope:** PostgreSQL sandbox only. This is not authorization for a database migration, production use, or an external send. OMEGA III evidence is unchanged.

## Install in a disposable dedicated schema

1. Have the database administrator create a dedicated, non-login migration owner and private schema owned by it. Run migrations 0005–0008 in order as that owner, with that schema as the current schema. Existing installations must audit object ownership, inherited ACLs, schema CREATE privileges, old credentials, functions and writers before opt-in. Do not run the migrations in public or use the migration owner in an application pool.
2. Provision a lease-required journal with the owner. Create separate unprivileged PostgreSQL login identities for writer, lease operator, evidence reader and (optional) delivery worker. Require a fresh login with no memberships, shared credentials, ownership, superuser, role/database creation, RLS bypass or replication rights. Prefer SCRAM; configure transport and credential distribution separately.
3. As the migration owner, grant access with `SELECT omega_bind_login('actual_login'::regrole, 'journal-id', 'writer')`. Repeat for scopes `lease`, `evidence`, `delivery`. Bind each login to only one scope and one journal. The policies use authenticated session identity, not a tenant header or caller GUC. Removing an ACL row disables RLS/API access; also revoke grants and revoke credentials separately. Rebind only clean or freshly provisioned logins.
4. Give the fenced journal adapter the writer pool and the lease manager the lease pool. Evidence readers see journal identifiers, sequence, hashes and entry metadata, but no raw value, evidence body, or lease fields. Writer can append but not alter or delete historical entries, change leases, or provision journals. This is not protection from the migration owner, superuser or another infrastructure authority. The authorized writer is still trusted for the contents of new entries in its own journal; the role and fence are not cryptographic proof of receipt authenticity. Base runtime performs the independent content checks.
5. Configure a separate delivery pool with the `delivery` login. `createPostgresOmegaDelivery` is off unless the host explicitly passes `enabled: true`. Run claim, consume, acknowledge only against its fixed local PostgreSQL inbox. An uncertain call is not a negative acknowledgement. On claim expiry, a replacement worker may reclaim; the inbox compares the persisted receipt/evidence/result/journal hash tuple and deduplicates by journal + settlement entry ID. Acknowledgement requires the matching inbox row. Explicit backoff starts at 100 ms and doubles; five attempts maximum. Exhaustion goes to DEAD unless matching inbox evidence supports local acknowledgement.

The outbox intent and settlement append are in one database transaction. No plaintext task/result or secret is copied into delivery records. No pre-migration backfill, remote endpoint, external side effect, production TLS proof, exactly-once network guarantee, live deployment, or automatic historical repair is claimed. Legacy 512-entry online limits still apply. Database owner/superuser separation, tenant ACLs, and protected migration/backup procedures remain operational requirements; migrations are not an automated live cutover.

## Reproduce

Use a disposable loopback PostgreSQL database named `kratt_inference_test` with a test-only role authorized to create fixture roles and schemas, and set `KRATT_INFERENCE_TEST_DATABASE_URL` privately.

```sh
node --test packages/kratt-orchestrator/test/integration/omega-{roles,delivery}-postgres.test.mjs
OMEGA_BENCH_SAMPLES=32 node --test packages/kratt-orchestrator/test/integration/omega-system-benchmark.test.mjs
```

Benchmark uses signed local computation over IPv4 loopback HTTP and independent PostgreSQL roles, accounting, delivery and evidence verification. The worker/pool reopen sample is not an OS/DB restart measurement; a separate delivery test starts a new worker process after the first worker loses an inbox acknowledgement. Phase III’s pure DAG microbenchmark is retained for historical context only, not a speedup denominator.
