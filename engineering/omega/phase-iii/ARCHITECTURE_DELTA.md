# Architecture delta
Leased PostgreSQL uses the existing Phase II kernel, with optional operator
provisioning per account. The journal remains append-only at runtime. Existing #121 detached attestation is reused under an explicit sandbox
signer; the execution receipt format and original DAG are unchanged.
The typed DAG is a new capability ID, `OMEGA.GENESIS.DAG.002`, with independently
scoped child capabilities, budgets, typed intermediate values and bounded fan-out.
The streaming archive verifier does not change online ingestion or runtime quotas.

Parallel PR #121 landed on the old stacked Phase II branch at
`b2852020e23a55c1ace4eb10fdf04fa6a0ffa0b8`. This branch imports only its
verified delta, keeps its signer and accepts fenced runtime composition;
no second signature protocol is published.
