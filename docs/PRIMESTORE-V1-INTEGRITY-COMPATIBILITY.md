# PrimeStore v1 integrity and compatibility note

## Scope

PrimeStore remains an append-only NDJSON journal with the existing v1 hash payload:
\`sequence\`, \`id\`, \`key\`, \`value\`, and \`previousHash\`. The \`hash\` is SHA-256 over the canonical \`JSON.stringify\` serialization of that payload. This is local tamper evidence; it is not a digital signature, encryption, remote backup, or proof against an attacker who can rewrite the whole journal and recompute its hashes.

## V26.7 verification rules

The verifier requires the exact six-property journal envelope (\`sequence\`, \`id\`, \`key\`, \`value\`, \`previousHash\`, \`hash\`), safe-integer contiguous sequence numbers, unique IDs, a valid previous-hash link, a valid SHA-256 hash, and canonical JSON serialization. Canonical equality rejects duplicate JSON properties, unexpected properties, and non-canonical whitespace. Empty interior records are rejected.

Both LF and CRLF record delimiters are accepted. A single final newline is optional. A valid historical final record without a newline is readable; a subsequent append adds the required separator but never truncates the record. The offline audit never normalizes or rewrites existing bytes.

## Explicit bounds

Defaults are intentionally generous and constructor-configurable:
- journal: 256 MiB;
- record: 16 MiB;
- records: 1,000,000;
- nested value depth: 128.

A deployment with a legitimate larger store can select reviewed higher values explicitly. All values must be positive safe integers and the record limit cannot exceed the journal limit.

## Read/write separation

The offline audit opens the already-existing journal as a read-only file descriptor. It rejects missing, non-regular, symlinked and checkout-local paths, verifies the opened file identity against the path, and performs reads through the descriptor. The ledger is constructed in explicit read-only mode; its append operation fails before input processing. No writer lock, directory creation, repair, cleanup, or journal append is performed by audit.

## Append and recovery behavior

The writer retains exclusive-create lock semantics and never removes a stale lock automatically. A record and any required newline separator are emitted in one append payload and synced. A failed or interrupted append is not repaired or truncated automatically: the next verification rejects an incomplete record. Lock cleanup occurs in a finally block. The existing journal schema and hash algorithm are unchanged.

## Compatibility

The writer's historic canonical JSON format and both LF/CRLF line endings remain supported. Journals containing blank records, duplicate JSON properties, non-canonical serialization, unknown envelope properties, invalid hashes, duplicate IDs, oversized records, or excessive depth are intentionally rejected. Such records were never emitted by the canonical v1 writer and cannot be silently normalized.
