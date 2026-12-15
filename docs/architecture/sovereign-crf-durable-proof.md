# P0.7 durable proof gate — sandbox only

The CRF proof store extends the existing source-selection and dual-signature
gate. Apply 0010_crf_proof.sql only to a dedicated kratt_inference_test database
schema. A trusted host supplies the tenant, current clock, trust snapshot,
root pin and minimum revision. A PostgreSQL row lock serializes revision
advancement and rejects same-revision manifest equivocation. Random 256-bit
challenges bind tenant, exact manifest revision/digest, direction and expiry.
Successful dual-signature verification consumes the challenge atomically.
A lost COMMIT acknowledgement returns BLOCKED, never a cached success.

The migration owner must be separate from the application role. For a real
deployment, grant only SELECT/INSERT and the required UPDATE columns on these
tables; deny DELETE, TRUNCATE, DDL and all OMEGA journal privileges to the
proof role. This grant deployment is not implemented by this change.
No challenge garbage collection or release-floor reset is permitted by the
application API. Database rollback/restore protection remains open.

The stored receipt digest is a claim, not verified receipt content. This
module intentionally returns receiptVerified:false, runtimeVerified:false
and admission:DENY; actual OMEGA receipt verification and external checkout
provenance remain separate gates. No canonical source selections, production
admission, external service connections, or financial actions are established.
The integration test uses generated test keys and an isolated schema, tests
concurrent consumption, pool recreation, revision conflict, rollback and
expiry. Pool recreation is not a PostgreSQL server restart.
