# SOVEREIGN FABRIC P0.4 — Universal Interoperability Protocol v1

## Contract and trust boundary

This is a restricted discovery/handshake profile, not a replacement for the existing CIA task, grant, evidence or execution contracts. All responses retain admission DENY.

Wire body: exact fields in hello.schema.json. The two list fields are strictly ascending comma-separated ASCII tokens (no duplicates); timestamps are nonnegative integer epoch milliseconds, at most 13 digits, with a maximum lifetime of 300000 ms. No arbitrary Unicode, floats, nested user payloads or escape-requiring strings are in this profile. The four SDKs encode precisely the same canonical CIA signing bytes (body, domain, kind). Arbitrary task payload interoperability is not claimed.

The sender uses the existing CIA Ed25519 signature with domain sovereign-cia/v1 and kind uip-hello. Wire framing uses the existing canonical encoder with kind uip-wire and signed statement as nested body. Receiver rejects noncanonical framing (including duplicate keys). Host supplies expected source, destination, both approved source pins, tenant, challenge, trust snapshot, time, minimum protocol version and allowed capabilities. Only v1 is implemented; no unimplemented version can be negotiated. Capabilities are authenticated discovery claims, never grants.

Challenge generation uses 32 random bytes. Trusted composition must bind the issued challenge to the session, protect the channel against interception, and provide the correct authoritative journal. PrimeStore reserve is a proof record, not a dispatch or execution transaction. No production identity or keys are included.

The signed ingress interface is reusable by JACKBOT and ETHER.NET9; their independent runtime adapters, mutual authentication/TLS and production network topology are not wired here. The HTTP loopback test actually opens a socket and checks a signed message and replay refusal using ephemeral keys. It is not evidence of real FRAME.9/GOLIATH OS services or network encryption.

## Verification

Run from root after npm ci:
- node --test packages/kratt-core/test/sovereign-uip.test.mjs
- node scripts/uip-cross-language.mjs (requires rustc, C++17 g++, python3 and locked TypeScript)
- npm test

Four-language harness compiles TS, Rust and C++, executes Python, compares canonical bytes to the golden vector and the existing CIA engine, verifies an Ed25519 signature over each output, and rejects 13 invalid argument vectors per SDK. SDKs expose encoders, not complete signing clients. Signature verification uses the Node CIA host, not separate cryptographic libraries in each SDK.

Optional pinned source-contract check (authenticated checkouts must already exist):
- node scripts/uip-cross-repo.mjs /path/to/FRAME.9 /path/to/goliath-os

It checks exact commit/blob identities, runs the pinned FRAME.9 format assertions and validates GOLIATH candidate manifest. It is not a remote service test. Do not report success unless executed. FRAME.9 observed main: 18eab40a83c72b8977ce896ce8d72a29226aeb50. GitLab 3xtrinity/goliath-os and ARHIDEKT/goliath-os both observed master e7d281574a5b5e649bc58c2009a8b784b4cbcf59; canonical authority is unresolved. No external repo was modified. NEXUS history recovery remains unresolved.

## UIP package mapping

| ID | Scope |
|---|---|
| UIP-01 | Versioned discovery protocol, restricted ASCII profile |
| UIP-02 | JSON Schema + runtime semantic validator; no generic factory |
| UIP-03 | TypeScript canonical encoder |
| UIP-04 | Rust canonical encoder |
| UIP-05 | Python canonical encoder |
| UIP-06 | C++17 canonical encoder |
| UIP-07 | Shared vector + cross-language canonical conformance |
| UIP-08 | Version negotiation (only v1 supported) |
| UIP-09 | Signed capability discovery with host allowlist |
| UIP-10 | Signed ingress proof and durable challenge reservation; JACKBOT wiring pending |
| UIP-11 | Transport-independent ingress seam; ETHER.NET9 channel/TLS pending |
| UIP-12 | FRAME.9 fixture handshake profile + pinned source contract check; runtime pending |
| UIP-13 | GOLIATH fixture handshake profile + candidate source pin; runtime pending |
| UIP-14 | Dedicated cross-language CI and optional cross-repo source gate; real cross-repo CI pending |
| UIP-15 | Conformance harness; integrated release verdict remains PARTIAL |

Base: 8b05dd522b4c11bf74a05eea87bb69318ad46db5. No automatic merge, external writes or live financial operations. No full-system admission.
