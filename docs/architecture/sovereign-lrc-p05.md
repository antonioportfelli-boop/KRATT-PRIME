# LRC P0.5 — sandbox runtime convergence

The existing UIP/CIA proof is transported over actual TLS 1.3, with mandatory
client certificate, CA validation, explicit SHA-256 leaf certificate pins,
ALPN, and TLS exporter challenge bound to this connection. The destination
returns a CIA Ed25519 receipt bound to both release pins, tenant, channel and
exact hello digest. Only one bounded message and receipt are handled per socket;
the server binds loopback only. No execution lease or side effect is created.

## Provisioning boundary

The host supplies private keys, CA and certificate pins, authenticated CIA trust
snapshot, expected release identities and an authoritative proof store. Tests
generate short-lived keys and certificates locally with OpenSSL; never deploy
them. No production key provisioning, authenticated trust-snapshot distribution,
certificate revocation service or canonical source approval is implemented.
A TLS proof is not authorization to call OMEGA. No external service is contacted.

The client and server are independent Node processes in CI. Test identities
represent FRAME.9 and KRATT, but do not execute the FRAME.9 application.
JACKBOT and ETHER.NET9 may compose this transport in a later integration, rather
than introducing a competing transport engine. GOLIATH/CERBERUS/TÖEPÄRA/OMEGA
service endpoints and deployment credentials remain required.

The server uses existing UIP receiveHello and PrimeStore. Optional PostgreSQL
adapter implements only the UIP proof reservation contract, with a unique row
and atomic INSERT ON CONFLICT. Migration must be applied explicitly to an isolated
database. No cleanup or replay expiry deletion; retain rows until an approved
retention policy exists. Database failure or uncertain acknowledgment denies.
CI uses a disposable PostgreSQL 17 container with ephemeral test credentials;
parallel reservation, restart and fresh-process verification are separate gates.
This is not an OMEGA transaction, transactional outbox, or cross-host exactly-once
guarantee. The PostgreSQL adapter is tested separately from the TLS fixture.

## Acceptance matrix

| ID | Implementation / remaining gate |
|---|---|
| LRC-01 | Authentic NEXUS source recovery blocked: bundle unavailable |
| LRC-02 | TLS/CIA identity binding; persistent proof records; production trust provisioning open |
| LRC-03 | Ephemeral test certificates/keys; host-owned provisioning boundary; production key lifecycle open |
| LRC-04 | TLS 1.3 mutual certificate auth, leaf pins, exporter channel binding and signed receipt |
| LRC-05 | Loopback connection seam; ETHER.NET9 independent runtime composition pending |
| LRC-06 | Signed UIP ingress and durable proof; JACKBOT network worker/outbox pending |
| LRC-07 | FRAME.9 role fixture; native FRAME.9 adapter pending |
| LRC-08 | GOLIATH independent native adapter pending |
| LRC-09 | Existing CIA proof unchanged; real CERBERUS admission pending |
| LRC-10 | Existing signed evidence contract unchanged; real TÖEPÄRA endpoint pending |
| LRC-11 | No execution or lease; transactional OMEGA integration pending |
| LRC-12 | PostgreSQL unique proof reservation, concurrent and restart test workflow |
| LRC-13 | NEXUS × Fabric convergence blocked until authentic bundle import |
| LRC-14 | Dedicated remote sandbox CI; cross-repository runtime test pending |
| LRC-15 | Integrated sandbox acceptance remains PARTIAL / DENY |

## Verification

Run `node --test packages/kratt-core/test/sovereign-lrc.test.mjs` with Node 22
and OpenSSL installed. Dedicated Actions workflow additionally exercises
PostgreSQL restart and fresh process replay. Only actual matching-SHA job logs
establish PASS. No skipped or unexecuted gate is accepted.

Base df347071c479245590ad1d2ae5b126f38ad56cf4.
NEXUS exact candidate 4aaaf914ea1e35664ae0869623b3d3afdf6c44b6 was not remotely
resolvable, reserved ref was af2a26597f80fed6863e87c05a9a5adc57a05c3f.
Do not re-create historic commits or merge recovery PR #137 as a shortcut.
No automatic merge, production admission or live financial operation.
