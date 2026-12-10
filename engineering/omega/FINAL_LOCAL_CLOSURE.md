# OMEGA final local closure checkpoint

Base: 3ee939d02b5f588d06d07ea4590699f286a50da8. Preserve the merged #124 execution kernel and fenced PostgreSQL backend.

- A loopback-only HTTP transport binds a host-owned bearer secret to the existing signed task admission. It exposes submit, status, receipt, reconcile, attest and explicit archive operations. Canonical JSON only, bounded input and concurrency, no provider transport. Default disabled; host must provision keys, account and journal. No production listener.
- Execution evidence is stored in a separate PrimeStore hash chain. The archive verifies Phase III Ed25519 attestation against host-pinned trust and allowed source commits on append and read; identical retries are idempotent. Journal failures latch until a fresh owner verifies state. Archive is separate from source inventory Continuum; no invented source inventory bundle. Recovery is explicit: after settlement, repeat the archive request with a still-valid signed grant; no computation or second settlement.
- No credential is archived. Archive is bounded to 256 entries, requires dedicated single-account path and trusted host filesystem, and is not an external timestamp or historical revocation service.
- External CERBERUS, TÖEPÄRA, PANDORA, JACKBOT, GOLIATH OS and GENESIS remain NOT_CONNECTED until actual canonical peer endpoints, trust pins and integration tests exist. The loopback transport is not an authenticated remote peer integration.
- CI evidence must be checked on the exact resulting commit; no readiness claim before that.

