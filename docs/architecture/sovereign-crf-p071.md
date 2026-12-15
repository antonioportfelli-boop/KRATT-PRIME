# P0.7.1 — checkout and receipt evidence gates

Extends merged PR #144; neither function grants execution or claims deployed
runtime. inspectCrfCheckout checks a trusted isolated pristine local Git
checkout against a host-provided pin, configured HTTPS origin label, tracked
blob bytes and file modes, rejects extra files and unsupported tree entries.
It does not authenticate the remote repository, establish canonical approval,
or protect against a concurrent hostile filesystem writer. Requires regular
files, no submodules/symlinks, bounded checkout size and trusted Git executable.
Use a separately authenticated checkout provider and immutable deployment
boundary before relying on it for deployment provenance.

verifyCrfGebReceipt reuses prepareGebTask and createOmegaComputationVerifier.
Only GOLIATH→KRATT GEB request scope; matches challenge and claimed receipt
digest, verifies actual signed bundle and deterministic computation with
explicit host revocation policy. It does not consume the CRF challenge,
prove journal inclusion or replace source approval and dual peer signatures.
The proof gate is intentionally not yet wired to the durable CRF store.

Tests exercise actual local Git and actual OMEGA PrimeStore settlement using
test keys and existing GEB fixtures. No external checkout or deployment
connection is claimed. All results keep runtimeVerified false and admission
DENY. Native FRAME.9/GOLIATH integration and certificate lifecycle remain open.
