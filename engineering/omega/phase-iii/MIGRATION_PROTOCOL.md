# Migration boundary
Apply 0005 then 0006 in a disposable, dedicated schema as a migration owner,
with the intended schema first on search_path when creating the trigger
function. For a new fenced sandbox account, explicitly provision
`omega_journal_heads(journal_id, lease_required)` with a unique journal ID and
`true`. Legacy heads remain unleased; do not silently enable this for a live
journal. Keep one authoritative backend per funded account.
For archive verification use the format-specific verifier and pin the trusted
head outside the supplied archive. Streaming archive verification is not
a file-to-PostgreSQL converter, cutover, backup policy, or rollback. No production
migration, dual-write or receipt-shape conversion implemented.
