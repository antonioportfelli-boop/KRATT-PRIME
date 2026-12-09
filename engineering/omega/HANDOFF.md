# OMEGA checkpoint 01: local deterministic work

Base: personal `antonioportfelli-boop/KRATT-PRIME` at
`9d091e5c6f29f6e9a08129c9a0c435ed82a56d68`. PR #114 was already merged.
Organization history is separate. Do not edit the `continuum/` lane in draft #115.
The branch is `work/omega/03-genesis-adapter`. Record the actual tip with
`git rev-parse HEAD`; this document does not pin a self-referential SHA.

```sh
work=$(mktemp -d)
cat > "$work/request.json" <<'JSON'
{"schema":"3xt-omega-local-request/v1","taskId":"local-rate-1","capabilityId":"GENESIS.MATH.RATE.001","input":{"quantity":84,"duration":2}}
JSON
node scripts/omega-local.mjs --allow-local-computation 1 "$work/request.json" "$work/receipts.jsonl"
node scripts/omega-local.mjs --inspect "$work/request.json" "$work/receipts.jsonl"
node scripts/omega-local.mjs --inspect-html "$work/request.json" "$work/receipts.jsonl" > "$work/audit.html"
node --test packages/kratt-orchestrator/test/omega-*.test.mjs
node scripts/omega-bench.mjs
```

This path is explicitly offline. No username or self-declared approval grants
access. Do not expose it over a network, pass real information or secrets in a
task ID, or use a shared, untrusted or production directory. The task ID is
immutable within the journal; a changed input is a conflict. The Linux CLI caps
the request at 2 KiB and prechecks the journal at 4 MiB; the same process
serializes up to 16 pending calls, and the logical journal ceiling is 1024 rows.
The event contains digest metadata only. The output and journal are **not** an
externally signed attestation or a spending reservation. The only quota unit is
one local deterministic calculation, not a token, worker lease or financial unit.

If an append acknowledgement is lost, the process returns BLOCKED without a
receipt. Investigate any writer lock separately: never delete an active lock or
truncate the journal. Open a fresh process on the same private journal and pass
the exact same request after ownership is re-established. When there is a
verified result, the runtime reuses it and repairs the missing metadata
projection without recalculating. If the result never reached disk, repeating
the pure operation is safe; this is not exactly-once dispatch for outside
effects. Read-only inspect never patches a missing projection.

Next narrow gate: integrate the next authenticated, local-only read path after
#115 is reconciled; validate the actual external CERBERUS, PANDORA and GOLIATH
policies rather than substituting the in-process fixture or broadening this
entry point. Keep real provider execution, money, and deployments disabled.

## Phase II handoff

Use [PHASE_II.md](PHASE_II.md) for the governed CLI, dedicated ledger,
operator authorization requirements and restart decision table. The Phase I
commands above remain unauthenticated local development tools and must not be
used in place of the Phase II boundary.

## PostgreSQL follow-up

See [POSTGRES_FOLLOWUP.md](POSTGRES_FOLLOWUP.md) for service isolation, migration,
operator prerequisites, capability boundaries and evidence.
