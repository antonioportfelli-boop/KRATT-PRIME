# Integration matrix
| Source → target | Interface and authority | Persistence / test | Status |
|---|---|---|---|
| KRATT → PostgreSQL | Version 0006 journal lease; host-owned pool and account-audience-bound local grant | Durable head, commit-time checks; exact-head CI lease suite | Local isolated integration; CI link in PR |
| KRATT → JACKBOT | Existing generated projection from settled intent | Existing persisted event and replay | Local only |
| KRATT → typed DAG | .002 allowlisted capability, separate issued parent/child scopes | Existing claim and settlement; real PrimeStore integration test | Local only |
| KRATT → evidence verifier | Existing #121 sandbox Ed25519 attestation; pin account, audience, issuer, key and expectations | Restart verification and offline CLI | Local only |
| CERBERUS / PANDORA / TÖEPÄRA / GOLIATH | No confirmed compatible authority endpoint | No external runtime tests | BLOCKED |
| GENESIS / PROMETHEUS / FRAME.9 / ETHER.NET9 | No new external interface exercised | No external runtime tests | NOT_CONNECTED |
