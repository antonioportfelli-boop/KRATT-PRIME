# NEXUS — FRAME.9 Source Genome Observation Verification

NEXUS accepts the optional, signed FRAME.9 host observation as source-integrity evidence through a dedicated verifier. The expected repository identity, commit, tree and manifest pin must come from an independent trusted registry.

The verifier enforces:
- FRAME.9 provider-native repository ID and canonical repository name;
- exact commit SHA, tree SHA and manifest SHA-256 match;
- Ed25519 signature and SHA-256 evidence digest;
- bounded observation freshness;
- exact payload shape with no unrecognized fields;
- workspace-clean claim;
- runtimeAuthority NONE, dispatch/execution/settlement false and productionAdmission DENY.

This is a contract verifier only. It does not create a source registry, issue certificates, change source admission, run FRAME.9, or grant runtime authority. The signing key and expected registry pin are supplied by the calling trusted host/authority.
