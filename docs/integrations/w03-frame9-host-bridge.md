# W03 FRAME.9 host bridge — STE-118

## Source-pinned input and output contracts

Producer: antonioportfelli-boop/FRAME.9 at 4fca91b73abdebf0c882266cd4877df4563b471c, tools/host-probe/frame9_host_probe.py v0.1.0, schema_version 1.
Consumer baseline: antonioportfelli-boop/KRATT-PRIME at 8021b4238fc9d35b92d7c18181e27f9179a77879; packages/kratt-core/src/hardware-capabilities.mjs and fabric-event.mjs.
Implementation: packages/kratt-core/src/frame9-host-bridge.mjs.

The bridge projects only Linux observations, CPU count, memory MiB and interface availability. CPU state DETECTED is descriptive; no inference backends are declared. Hostnames and affirmative identifying-data flags are rejected. Free-form OS/CPU/product strings are not forwarded. Missing data remains null or empty. The snapshot is time-bounded and a fabric event carries a caller-supplied correlation ID. Identity and evidence are UNVERIFIED; authority is NONE.

The optional local client reads only GET /v1/snapshot on 127.0.0.1, with trusted-host supplied credentials, port and explicit authorize callback. The callback defaults to DENY and must be wired by the trusted host to existing admission policy. No endpoint activation, remote transport, browser credential, provider enrollment or automatic dispatch is included. Do not expose the probe port externally. No secret values in journal, reports or logs.

`node --test packages/kratt-core/test/frame9-host-bridge.test.mjs`

Tests use synthetic fixtures and a local HTTP test double; they do not prove a user's physical-device connection. Android/Windows device support, policy integration, identity enrollment, external event delivery and independent evidence validation remain NOT_CONNECTED.

## Work ownership

W01 JACKBOT owns delivery/execution and JIF/JBE.
W02 PROMETHEUS owns analysis and proposals.
W03 owns this narrow adapter and compatibility fixtures; no competing optimizer, provider gateway, policy engine or memory store.

Next: review CI for exact head, integrate the authorized host call into existing runtime only after W01/W02 interface ownership is reconciled, then run a separately authorized real local probe. Rollback: revert this scoped PR; no DB migration or production mutation.
