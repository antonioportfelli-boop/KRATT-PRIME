# Sovereign Fabric P0: release-candidate structural gate

Status: BLOCKED for integrated sandbox. This is a narrow release preflight, not a new orchestrator, runtime registry, policy engine or authorization service.

## Scope
The candidate records 17 component identities and 33 directed internal/telemetry links required by Directive 06. Bidirectional communication is represented by two edges; hard startup dependencies are a separate graph. Empty hard dependencies are placeholders, not assertions that no dependencies exist. All supervisors are logical control-plane ownership, not network routing or delegated authority.

Canonical source pins require explicit ARHIDEKT approval; observed commits are not approvals. Runtime bindings and receipt references are not authenticated by this preflight. Every result has admission DENY, including well-formed input. The existing CERBERUS/TÖEPÄRA and execution boundary remain authoritative.

## Run
```sh
node --test packages/kratt-core/test/sovereign-release-preflight.test.mjs
npm test
```
The test file matches the existing root test glob. CI and local test outcomes must be recorded separately; no PASS claim is made in this document.

## Source recovery
Base: af2a26597f80fed6863e87c05a9a5adc57a05c3f.
PR #137 recovery script: 5e58eb99169fb8a2ee499af3e320b15a653118af.
Required original VI.2: c1327d793faafa102d71706fe41d318acaa64ef2.
Required original VI.5: 22512cbc86a18dcc3b7f95b97db70b898d7d008d.
Required original NEXUS: f28b0f8e101d3e86a5da00554b4de1d6012e66a4.
Do not merge recovery PR or bypass historical ancestry. Verify authentic bundle and two patches using the pinned hashes in scripts/nexus-recovery-publish.sh on PR #137. No publishing without the actual pack.

## Next gates
- Approve canonical repositories and version pins, including divergent AURA/KRATT histories and GOLIATH candidates.
- Map actual capability and dependency contracts to existing implementations; resolve unknown startup dependencies.
- Implement independent receipt verification through the existing trust boundary and bind tenant, identity, capability, release SHA and expiry. Never treat a reference string as a verified grant.
- Recover OMEGA/NEXUS history, run actual cross-repository and database restart tests, and bind all runtime evidence to exact source versions.
- External provider probes and the NEXUS-to-JACKBOT runtime bridge remain out of scope of this structural gate.
- Reconcile STE-103/104/105/106/107/117/119/120/121/122 against genuine evidence; no issue is closed by this preflight alone.
