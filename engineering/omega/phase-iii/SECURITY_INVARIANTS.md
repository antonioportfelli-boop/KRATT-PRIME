# Safety invariants
Existing admission, idempotency and held-claim rules remain in force. Lease
state and journal state lock the same PostgreSQL head row. The database checks
the fence at commit as well as the adapter checking before writing and the
kernel checking before local computation. The fence is not a secret or a
substitute for a trusted application database role. A caller with arbitrary
SQL access and trusted-role privileges can bypass application policy.
Lease-bound kernel construction additionally pins the authority audience to
the provisioned account; this is not full database tenant isolation.
Only database time controls lease age. No general external-side-effect fencing.
An Ed25519 signature authenticates a statement under a pinned test-domain key;
it never proves that a result is true, confers authority, or proves an external
service ran. No production roots or private credentials in the repository.
