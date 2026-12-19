# W03 review of FRAME.9 capability manifests

The Linux CLI emits `frame9.host-capability-manifest/v1` from probe 0.2.0.
The existing W03 consumer expects `3xt-fabric-event/v1`. The two formats
carry different information. Keep the 0.1.0 snapshot parser and the signed
native intake separate from this path.

```mermaid
flowchart TD
  A["FRAME.9 CLI output"] --> B{"Canonical bytes and v1 fields?"}
  S["Supervisor ID, time and event metadata"] --> C{"ID, age and metrics valid?"}
  B -->|Yes| C
  B -->|No| R["Reject before creating an event"]
  C -->|No| R
  C -->|Yes| E["frame9.host.observed"]
  E --> F["Structural review only"]
```

## Boundary

Import `reviewFrame9Manifest` from
`packages/kratt-core/src/frame9-manifest-review.mjs`. Supply raw stdout as a
Buffer, independently assigned event metadata and a supervisor context with
`expectedHostId`. The optional clock uses epoch milliseconds. The default
age limit is 60 seconds and the maximum is 300 seconds. A timestamp must be
UTC with milliseconds. Future timestamps are invalid.

The decoder accepts one optional final LF and at most 65,536 bytes including
that LF. The W03 canonical JSON parser rejects duplicate keys, invalid UTF-8
and unsafe numbers. The adapter checks every nested object. It rejects
unknown fields, inconsistent capabilities, non-Linux input and safety claims
that differ from the probe contract. Failure returns no event. Never fall
back to the legacy parser or copy the raw record into a log.

Both input formats share the hardware projection and fabric event validator.
The event uses only caller-supplied source IDs, time, normalized architecture,
aggregate resources and interface availability. The opaque host ID and runtime
versions stay local. The Linux probe advertises memory access when it can read
procfs and sysfs presence when it can inspect that directory. Reads can still
yield null metrics. CPU detection lists no executable backend. The W03 MiB
limit keeps conversions to bytes safe. The amd64 alias maps to x86_64.

Only `review.event` is the event. The enclosing decision keeps UNVERIFIED,
NONE, DENY, dispatchAllowed=false and executionStarted=false. Matching a
supervisor-assigned ID checks consistency only. A structural receipt cannot
supply workload enrollment, a fresh signed challenge, a trusted build,
a human approval, a durable nonce or runtime permission.

## Reproduce

Use Node 22 on Linux. For the cross-repository check, use a local FRAME.9
checkout from `antonioportfelli-boop/FRAME.9` (GitHub ID 1408364881).
The checker reads the Git object at HEAD and runs only the reviewed Python
bytes after checking the commit, tree and SHA-256. It does not execute the
working copy, fetch data, verify provider ownership or contact a recipient.

```sh
node --test packages/kratt-core/test/frame9-*.test.mjs
node scripts/check-frame9-manifest.mjs /absolute/path/to/FRAME.9
```

| Reviewed input | Commit | Coverage |
| --- | --- | --- |
| FRAME.9 main at inspection | `c35af07dc2350b3f6112cbfa26929bcfd3d8b11b` | Existing emitter |
| FRAME.9 PR #80 | `69bc8d44dc236ebc5bf361a0f0d8f96866f6a543` | Stricter producer validation |

These revisions are test inputs. A changed commit, including a squash or
rebase, requires a new review before repinning. A reviewer can withdraw
this branch without changing a service, production configuration or database.
