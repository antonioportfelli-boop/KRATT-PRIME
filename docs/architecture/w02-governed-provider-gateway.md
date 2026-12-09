# W02: governed provider gateway, checkpoint 01

Base: d45c0207d478cded63c0ed6bfc60f3cf588dc71c. Preserve PR #115 and OMEGA Phase II PR #118 independently; do not promote or overwrite either.

## Implemented
- Reciprocal PostgreSQL claim isolation: default shared workers exclude OpenAI, explicitly scoped workers select one provider, disabled inference hosts cannot acquire any lease. These are host-level SQL constraints, not DB row-level security or a replacement for approval/fencing.
- A server/developer-operated gateway with exact request shape, trusted host principal, immutable request binding, explicit host admission, one in-flight request, bounded admission wait, and fail-closed restart after uncertain outcomes. No external dispatch path, fallback or automatic retry.
- Two fixed local routes: GENESIS rate calculation via existing OMEGA local runtime (independent math contract, not verified remote Genesis source), and JACKBOT bounded work planning via the actual planner.
- Recheck persisted OMEGA receipt and JACKBOT event projection before returning success. Existing PrimeStore journal remains the source of truth for this local path. Principal-scoped task identity prevents accidental cross-principal reuse; it does not provide authenticated multi-tenant storage.
- Source-only provider discovery and process-local aggregate counters. Existing OpenAI durable inference host is accurately inventoried as implemented but policy blocked in the GET-only capability registry.

## Composition example
```js
import { createGovernedProviderGateway, GATEWAY_SCHEMA } from "./packages/kratt-orchestrator/src/host/governed-provider-gateway.mjs";
import { PrimeStore } from "./packages/kratt-core/src/prime-store.mjs";

// authorizeLocal must be an independently trusted host policy function.
// It receives a pinned binding and returns decision, principalRef,
// requestDigest, providerId and capabilityId. Never accept caller-supplied grants.
const gateway = createGovernedProviderGateway({
  store: new PrimeStore({path: "/host-owned/private/journal.jsonl"}),
  principalRef: authenticatedPrincipal,
  authorizeLocal: trustedLocalPolicy,
  enabled: true,
  computeUnits: 1
});
const result = await gateway.execute({
  schema: GATEWAY_SCHEMA, taskId: "example-01",
  providerId: "genesis-local", capabilityId: "GENESIS.MATH.RATE.001",
  input: {quantity:84,duration:2}
});
```
Only instantiate with a host-owned journal, one active owner and read-only trusted admission callback; do not expose as a public API. The example uses host-owned dependencies, not embedded credentials or a fake production authority. Admission timeout parks the instance; restarting requires the host to resolve any outstanding authority operation. The local computeUnits check is a simulated per-operation limit, not cumulative durable resource accounting. Local receipts are unsigned; no production or external execution authority follows. JACKBOT planning returns an estimate only and writes no execution receipt.

## Work-package status
| Package | Status |
| --- | --- |
| W02.01 Contract | Local wire implemented |
| W02.02 Lease isolation | Implemented, requires exact-head integration CI |
| W02.03 Discovery | Source inventory only |
| W02.04 Router | Two fixed local routes, no live provider routes |
| W02.05 Resource intelligence | Existing planner estimates and local simulated cap; production accounting blocked |
| W02.06 PANDORA | NOT_CONNECTED; no real financial authority |
| W02.07 GENESIS | Existing local math contract used; remote source UNVERIFIED |
| W02.08 PROMETHEUS | NOT_CONNECTED |
| W02.09 JACKBOT | Local planner and existing journal projection |
| W02.10 CERBERUS | Trusted admission port only; external authority NOT_CONNECTED |
| W02.11 TÖEPÄRA | Local persisted receipt integrity check; external verifier NOT_CONNECTED |
| W02.12 RÄSTIK | Local adversarial regressions, no external service |
| W02.13 Recovery | Local restart and no fallback; provider reconciliation remains dedicated |
| W02.14 Memory | Existing PrimeStore reused; cross-system memory BLOCKED |
| W02.15 Observatory | Process-local counters and source discovery; no production telemetry |

## Gates
Run npm test, typecheck/build, PostgreSQL inference integration tests on exact review SHA. Reconcile parallel PR #118's governed resource accounting before expanding local runtime authority; preserve PR #115's evidence continuum. No live provider calls, financial operations, production deployment, or automatic merge.
