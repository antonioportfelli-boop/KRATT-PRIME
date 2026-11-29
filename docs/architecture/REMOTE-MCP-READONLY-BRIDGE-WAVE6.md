# Wave 6 — GitLab + TinyFish Read-Only MCP Bridge

Status: **feature-branch implementation candidate**. This change has not executed a live remote MCP connection or a GitLab write.

## Source-of-truth findings

The 2026-11-29 browser audit supplied with this task reports:

| Source | Observed revision | Audit finding | Engineering decision |
|---|---|---|---|
| `ARHIDEKT/my-side-project` | main `3e17e29e596faea262d75319fe8158d32cb6ed17` | 918 commits; `src/KRATT` and FRAME.9 source are absent from the inspected main tree | Keep this project as the Lovable-derived application. Do not add speculative KRATT/FRAME.9 directories. |
| `goliath-os1/goliath-os` | `feat/kratt-prime-core-frame9-bridge` at `f31639a35d1b8727e6bdf1f2a0d5fc51c3770449` | `src/` contains only `privacy/`; the audit reports the bridge file was deleted | Treat this branch as an incomplete bridge proposal, not a working integration. |
| `antonioportfelli-boop/KRATT-PRIME` | main `2bb65273b3fd8603fc13fb7e3795a02548c53a46` | Existing adapter contract, integration governance, capability registry and governed dispatch primitives | Reuse these as the policy boundary; do not create a parallel authorization engine. |

The first two rows are user-supplied audit evidence, not independently re-read GitLab source in this session. The connected Git provider exposes the ARHIDEKT, 3XTRINITY and GOLIATH OS GitLab namespaces, but this change does not claim private repository file-write access.

## Remote MCP endpoints

- TinyFish hosted MCP: `https://agent.tinyfish.ai/mcp` (Streamable HTTP).
- GitLab.com MCP: `https://gitlab.com/api/v4/mcp` (Streamable HTTP).

The client pins those endpoints in code. It does not accept arbitrary caller-supplied URLs, follows no redirects, retries no operation, stores no credential and requires a trusted server-side `authorize` callback for initialization, tool discovery and each tool call.

## Initial allowlist

### TinyFish

Allowed: `search`, `fetch_content`.

Not allowed: browser automation, browser-session changes, profile changes, monitors, cancellation, account changes or any other tool. Browser automation can cause external side effects, so it must be proposed and request-bound-approved in a later execution phase.

### GitLab

The client exposes a read-only subset of GitLab's `meta`, `core`, `merge_requests`, `work_items`, `repository`, `ci` and `wikis` toolsets. It excludes project creation/updates, commits, branch creation, merge-request creation/approval/merge, pipeline mutation, notes and other writes.

The allowlist filters the remote `tools/list` result and is checked again before `tools/call`. A provider cannot expand its local permission by advertising more tools.

## Authentication

The adapter accepts an injected asynchronous access-token provider. Tokens are retrieved at request time, added only to the outgoing Authorization header and never retained as a token string, written to disk or included in errors.

GitLab documents OAuth access tokens with the `mcp` scope or fine-grained personal access tokens with the MCP tool resource and Execute permission. Legacy PATs, project access tokens and group access tokens are not accepted by its MCP server. OAuth dynamic client registration and user consent are the preferred next integration step; the current adapter does not implement that interactive OAuth flow.

The TinyFish hosted endpoint uses its hosted MCP authentication flow. The adapter can receive a token from a host-owned credential provider, but does not implement the OAuth browser handshake itself.

## Runtime integration contract

The orchestration host must supply `authorize({ providerId, operation, argsDigest })`. It must derive principal, task, operation, resource scope and request-bound approval from trusted server context and call the existing KRATT policy/approval layer. Client-supplied arguments are reduced to a canonical SHA-256 digest for that check.

Expected lifecycle:

1. `DISCOVERED`
2. `CONNECTED_UNVERIFIED`
3. `VERIFIED_READ_ONLY` only after successful handshake, tool-discovery checks and live source verification.
4. Read operations remain read-only.
5. Writes require a separate adapter contract, policy operation, request-bound approval, replay protection, durable audit event and explicit human authorization. This feature does not implement or enable that stage.

## Validation boundary

Tests use a mocked Streamable HTTP peer. They verify protocol negotiation, session handling, allowlist enforcement, policy callback enforcement, GitLab authorization header injection, safe 401/403 mapping and argument rejection. They do **not** prove that GitLab or TinyFish credentials are configured, that either private repository has been read, or that any remote mutation can safely run.

## References

- TinyFish MCP server: https://github.com/tinyfish-io/tinyfish-mcp-server
- TinyFish hosted endpoint: https://agent.tinyfish.ai/mcp
- GitLab MCP server: https://docs.gitlab.com/user/model_context_protocol/mcp_server/
- GitLab MCP tools: https://docs.gitlab.com/user/model_context_protocol/mcp_server_tools/
