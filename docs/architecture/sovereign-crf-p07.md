# P0.7 — Cross-repository federation bootstrap

This is CRF-01/02 and a proof-only subset of CRF-15. The source candidate
manifest is an observation, not an approved release. All 17 component
identities remain unselected. GOLIATH has two observed GitLab candidates at
the same commit, which does not establish canonical ownership.

The host must provision an independently trusted ARHIDEKT root key and source
pin, trusted clock and durable minimum release revision. A root Ed25519
signature binds the full release manifest, tenant and revision. Selection must
be one exact observed candidate. The trust floor is a host dependency;
same-revision equivocation protection is not implemented in this CRF gate.
Source approval never authorizes runtime or deployment.

A proof-only endpoint observation requires both endpoint signatures over an
approved manifest digest, directed P0 edge, fresh host challenge and receipt
digest. This does not independently inspect a deployed checkout, consume a
nonce, validate the actual receipt content or prove external runtime activity.
All outputs retain admission DENY and runtimeVerified false.

Observed KRATT main: c70c0d885f9cf94b11b227d5e96fbe510bf815fd.
FRAME.9 main: 18eab40a83c72b8977ce896ce8d72a29226aeb50.
GOLIATH master candidates 3xtrinity/goliath-os and ARHIDEKT/goliath-os:
e7d281574a5b5e649bc58c2009a8b784b4cbcf59.
Other candidates are deliberately empty pending source inventory.

Next: authenticated source checkout/remote verification, explicit source
approval, native service integration and independent process identity,
least-privilege database roles, certificate lifecycle, real receipt verification,
durable nonce consumption, and cross-provider CI. Use P0.6 runtime and
existing adapters, never competing orchestration engines. No external
repositories changed in this bootstrap. NEXUS recovery PR #137 remains open.
No automatic merge, production admission or financial operations.
