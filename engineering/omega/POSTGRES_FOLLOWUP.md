# OMEGA II: PostgreSQL durability follow-up

**PARTIAL.** This extends #118 on its isolated branch. It does not enable providers,
contact external authority services or deploy anything. There is one existing execution
kernel, not separate account or scheduling rules for the two storage adapters.

## How the isolated host uses it

An operator applies `packages/kratt-core/migrations/0005_omega_postgres_journal.sql`
in a dedicated PostgreSQL schema, provisions a journal head using parameterized
`INSERT INTO omega_journal_heads (journal_id) VALUES ($1)`, and gives the runtime
role only schema USAGE, SELECT on both tables, INSERT on entries, and
UPDATE(sequence,hash) on heads. The runtime role must not own the schema or be
able to modify entries, create journals, delete, or truncate. Only the dedicated
OMEGA writer gets these privileges; use separate roles/isolated schemas for
independent trust domains. Set the pool search_path and connection settings
outside task input. Direct, unrestricted database writes bypass kernel policy.

Pass the isolated pool to `createOmegaPhase2PostgresRuntime` in
`packages/kratt-orchestrator/src/omega/phase2-postgres.mjs`, along with a
trusted local authority from the existing factory, `accountId` (matching the
provisioned journal ID and unique audience), `capacityUnits`, an exact source
commit pin, and explicit `enabled:true`. Absent configuration, the existing
PrimeStore CLI and default-off behavior remain unchanged. No DSN or signing
keys belong in tasks, receipts, examples or this repository.

A snapshot read verifies sequence, ID, content hash links and head together.
A write locks the journal head, checks the pinned predecessor, and commits
both the immutable entry and next head in one transaction. A second owner
with a stale snapshot blocks rather than acting on a changed balance. A
failed COMMIT acknowledgement poisons the connection and that owner; create
a fresh owner and use the existing replay/reconciliation rules. A claim
without evidence still holds its units and does not automatically re-execute.

The settlement row remains the immutable event intent; JACKBOT projection
can be reconstructed from it. This is not atomic publication to a remote
JACKBOT transport and is not exactly-once external delivery. The PG chain
is local unsigned evidence, not a TÖEPÄRA signature. File PrimeStore and
PG hash formats differ intentionally; there is no silent journal migration
or agreement between two stores. Never fund the same account separately
in both backends. No distributed lease, multi-primary/failover or
production availability claims. Reads verify the bounded whole journal
(max 512 rows); no production benchmark is implied.

## Evidence and unconnected systems

The separate PostgreSQL suite runs only against a disposable loopback
PostgreSQL instance, including in the configured GitHub Actions service.
It verifies the existing signed 84 ÷ 2 kernel, a new owner reusing the same
receipt, stale concurrent budget owners, lost acknowledged settlement,
orphaned claim recovery, corrupt data and missing provisioning. A local test
run without that server reports skips, not database passes. Keep PostgreSQL
CI results separate from external-system verification.

| External gate | Verified candidate source | Why it remains blocked |
| --- | --- | --- |
| CERBERUS | STE-13/STE-33/STE-34: canonical source and admission endpoint not verified | No trusted issuer contract or authenticated sandbox endpoint for OMEGA. Local KRATT policy is not external CERBERUS. |
| PANDORA | [GitLab sandbox model at pinned revision](https://gitlab.com/ARHIDEKT/my-side-project/-/blob/ea5a3c577b1c12f2e96b96811501d711e2fbcbfd/src/lib/pandora/model.ts) | Synthetic financial model, not an authenticated compute-unit service. PostgreSQL support here does not call it. |
| TÖEPÄRA | [GitLab signal verifier](https://gitlab.com/ARHIDEKT/my-side-project/-/blob/ae2eb42a16bc4e2a32c4da8b479e98141d73108b/src/lib/kratt/toepara.ts) | Engagement signal verification is not cryptographically signed execution verification. |
| GOLIATH | [GOLIATH GitLab MR !6](https://gitlab.com/goliath-os1/goliath-os/-/merge_requests/6) | Draft FRAME.9 observation intake is not a task submission or polling contract. |

## Capability registry extension

Ten versioned direct capabilities now run locally: the original rate, mean,
dot product and bounded directed graph distance, plus dependency planning,
range constraints, budget-constrained single-option selection, rolling time
series, affine transformation and evidence hash/binding checks. The existing
DAG can still compose the original four. The six additions are direct-only
because their richer types are not exposed to the DAG. None confers execution
authority. Evidence hash verification does not establish issuer authenticity,
time or external provenance.
