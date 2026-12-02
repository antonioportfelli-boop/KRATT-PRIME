# Write authorization model

Status: implementation/security guidance aligned to the audited KRATT contracts, 2026-11-29.

## Invariant

READ does not grant WRITE. Agent proposals, user interface state and client-supplied flags such as authorized=true are not approval artifacts. Missing or invalid evidence, policy conflict, expired approval, mismatched request/digest, replayed nonce, cancellation or lost worker lease must deny execution.

## Required binding

Every write request must bind authenticated actor and trusted tenant context; repository, branch and exact path scope; action and target resource; immutable patch/task digest; approval identity, authority, expiry and one-time nonce; trusted evidence references and provenance; request and correlation identifiers; and current cancellation/kill-switch state.

The approval must be independently verified by a trusted server-side verifier. A changed patch digest, branch, target, actor or action requires a new approval. The proposer cannot approve its own proposal.

## Execution order

Authenticate -> validate task -> load trusted context -> verify evidence -> verify approval and nonce -> evaluate policy -> confirm cancellation/lease -> persist intent -> dispatch bounded adapter -> persist outcome/audit.

The UI is not the authorization authority. The server-owned composition root must own keys, trusted clocks, evidence verifier and durable nonce store. The current trusted runtime explicitly requires a durable nonce-store contract and does not provide an in-memory production fallback.

## Operational defaults

External writes, production deploy, merge, main push, role changes, secret changes and production migrations remain DENY unless separately reviewed and authorized. Read-only inspection may proceed without acquiring write authority. Never print tokens, keys, cookies or secret values in logs or reports.
