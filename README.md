# KRATT PRIME — governed execution workspace

This repository is the KRATT PRIME engineering workspace. It contains the governed core, runtime and orchestrator, while retaining AURA as a separate visual product. The root browser entry point is **AURA**, not the KRATT PRIME Console.

## Product and source boundaries

| Product / subsystem | Source location | Responsibility |
|---|---|---|
| KRATT PRIME core | `packages/kratt-core/` | Contracts, policy, authorization, capability registry, evidence and construction ledgers |
| KRATT PRIME runtime | `packages/kratt-runtime/` | Governed execution, durable evidence and worker leases |
| KRATT PRIME orchestrator | `packages/kratt-orchestrator/` | Task orchestration, local server and adapters |
| KRATT PRIME Console | `products/kratt-prime-console/` | Separate local-first Signal-to-Evidence user interface |
| AURA root web shell | `index.html`, `src/`, `vite.config.ts` | AURA visualizer browser application |
| AURA nested copy | `trinitywayve-aura/` | Separately manifested AURA copy; source parity with the root shell and official AURA repository is not established |
| GOLIATH kernel specimen | `packages/goliath-kernel/` | Experimental kernel-facing component; not the independent GOLIATH OS repository |

AURA's official organization repository is maintained separately from the AURA shell embedded here. Do not replace the AURA browser application with the KRATT Console. The personal and organization KRATT PRIME repositories also have divergent Git histories; neither is declared the single canonical source by this README.

## Runtime entry points

From the repository root:

```bash
npm ci
npm run aura:dev
npm run aura:typecheck
npm run aura:build
```

The compatibility aliases `npm run dev`, `npm run typecheck` and `npm run build` continue to target the root AURA browser application.

KRATT core and orchestrator tests:

```bash
npm run kratt:test
# compatibility alias
npm test
```

KRATT PRIME Console (loopback-only local development server):

```bash
npm run kratt:console
```

The server defaults to `127.0.0.1:4174`. Its local health response reports `local-development`, `externalConnections: false` and `externalWrites: false`. It is a local preview, not a hosted service or verified provider connection.

JACKBOT exposes read-only integration inventory endpoints in the same loopback console:

- `GET /api/jackbot` — event-loop status plus integration-fabric summary.
- `GET /api/jackbot/fabric` — providers, resource identities, bindings and delivery metadata.
- `GET /api/jackbot/connections` — GitHub/GitLab connection descriptors and evidence freshness.
- `GET /api/jackbot/bindings` — event schemas, cursors, correlation keys and deduplication contracts.

The seeded GitHub/GitLab resources are configured identities, not runtime-authenticated sessions. All begin `DISCOVERED`; external bindings remain inactive until a host-owned authenticated READ probe is independently verified and a poll worker is explicitly composed. The current local server does not expose HTTP mutation routes for connections or bindings.

When started directly, the local server persists JACKBOT's integration fabric with the append-only PrimeStore journal at `~/.kratt-prime/jackbot-fabric.journal`. Override this path with `KRATT_JACKBOT_FABRIC_STORE_PATH`. PrimeStore provides hash-chain integrity, not encryption or cloud replication; only opaque credential references and non-secret metadata may be stored.

Static UI-only preview (without the local API):

```bash
npm run kratt:console:static
```

## Benchmarks

```bash
npm run kratt:bench:throughput
npm run kratt:bench:end-to-end
```

Benchmark output must be interpreted with the recorded workload and runtime configuration; it is not evidence of customer-facing service performance.

## Engineering constraints

- Node.js 22 is the repository runtime contract.
- Preserve separate product identities and repository histories.
- Provider writes, privileged host execution and production database operations remain disabled unless the central KRATT authorization and evidence contract explicitly permits them.
- A catalogue, code path or passing unit test is not proof of live external connectivity.
- No production deployment is performed by this repository's local development commands.
