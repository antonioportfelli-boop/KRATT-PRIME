# V15.2 source-byte attestation (partial)
The trusted-host API selects a registry-owned descriptor; the graph or candidate
cannot supply a path. The GitHub-only verification path reuses current signed
CRF source authority, bounded provider acquisition and immutable checkout
inspection. It checks fork state, exact tree, strict Git object integrity,
tracked module SHA-256 and the root package-lock SHA-256. It rejects unsupported
checkout entries, and rejects Git LFS pointers for the selected materials.
The receipt binds the registry entry, tenant, source authority, source materials,
issuer and validity window. It does not authorize runtime use.

The host must supply an isolated, non-mutating checkout and its own expected
lock digest, trust snapshot, fork policy and repository-scoped credentials.
A receipt is historical; re-verification is needed for present trust. Export
identity is declared and bound, not semantically verified. Build/test evidence,
independent provider-hosted invocation, GitLab material policy, approval,
transactional admission and native federation are not established here.
