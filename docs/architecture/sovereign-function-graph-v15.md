# V15.1 declarative graph validation

The graph compiler uses a host-constructed registry snapshot. A graph cannot
import a function or select a module path, and the compiler never executes a
node. The snapshot records exact source/module/export and contract digests,
but **does not attest** that the recorded source was checked out or verified.
A changed source tuple, export, port schema, resource requirement or verification
requirement changes the entry and snapshot digests. Old graph bindings then
fail validation. Do not expose snapshot construction to an untrusted request.

The graph binds one typed writer per input. An edge with `sourceNode: null`
binds a declared external port; other edges bind a node output. The graph
explicitly allows zero-input source nodes through `requiredRoots`. All input
writers must be reachable for any node to be reachable. Each named required
output must point to a reachable, type/semantic/version/unit-compatible port.
Nonoptional nodes must also contribute to a required output. Optional
disconnected diagnostics are allowed, but cannot satisfy a required output.
Each provider-qualified repository ID has a single source tuple per graph.

Topology uses lexical tie-breaking. Node, edge, port, root and reference
ordering is semantic rather than positional. The JSON boundary rejects
duplicate keys and non-round-trippable numeric/string tokens; ordinary JSON
formatting whitespace and schema-key order do not affect the semantic digest.
CIA v1 versioned domain separation and SHA-256 are reused as-is; no historical
canonicalization or attestations are rewritten. Limits: 64 nodes, 128 edges,
16 total ports per node (and up to 16 declared inputs or required outputs) and 65,536 input bytes. CIA's separate canonical byte limit
also applies. Resource totals conservatively sum all node requirements; they
are not a measurement or scheduling prediction.

A candidate manifest replays the exact estimation receipt and recomputes the
graph instead of trusting a supplied graph receipt or boolean. It binds tenant,
policy, source pins, evidence references, and a time window. This only reaches
`GRAPH_VALIDATED`. Evidence references are not attestations: independent
source/build/test verification, request-specific human approval, durable nonce
consumption, lost-COMMIT recovery and revocation are outside this slice.
No production admission, dispatch or execution authority can be returned.
