# Wave 7 MCP transport execution barrier — 2026-12-03

**Work package:** WP-07 legacy MCP bypass hardening  
**Status:** IMPLEMENTED — exact-head CI pending  
**Scope:** GitLab and TinyFish Streamable HTTP MCP adapters only

## Policy boundary

The current outbound provider policy allows fixed HTTPS GET adapters only. GitLab/TinyFish Streamable HTTP MCP uses POST and therefore remains `BLOCKED`. This is not a temporary UI state: it is enforced at the central orchestrator adapter descriptor.

## Implemented barrier

The legacy `registerRemoteMcpAdapters` bridge still creates discovery descriptors so the two provider identities remain visible. However:
- Registered MCP adapters now declare `permissions.read = false` and `permissions.write = false`.
- No read implementation is registered with the orchestrator.
- Bridge `connect()` returns `BLOCKED / GET_ONLY_NETWORK_POLICY` without initializing a client, resolving a token or sending a network request.
- Bridge `read()` returns the same explicit policy block and does not call `orchestrator.executeRead()`.
- Direct `RemoteMcpReadOnlyClient.initialize()` continues to reject the POST transport before token resolution and fetch, covered by its unit tests.

A later operator cannot promote the registered MCP descriptor to `VERIFIED_READ_ONLY` and then execute it through the orchestrator: the adapter has no read permission. The added regression test simulates a trusted test-only lifecycle promotion and verifies direct `executeRead` still returns `READ_CAPABILITY_NOT_GRANTED` for both providers.

## Regression assertions

The updated test asserts:
- both MCP adapters remain discoverable but have no read/write grants;
- both provider connect/read entry points return the GET-only policy block;
- direct orchestrator execution is denied even following a test-only trusted lifecycle transition;
- no fetch, token resolver, authorizer or verification-evidence factory is invoked.

## Change boundary

No alternate POST transport, arbitrary provider URL, provider token, permission expansion, or external write was added. This is a denial-hardening change; the allowed GET-only provider adapters continue to use the existing governed HTTP bridge and orchestrator.
