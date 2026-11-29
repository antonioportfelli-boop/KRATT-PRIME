# Wave 6 — GitLab + TinyFish Read-Only MCP Bridge

Status: **feature-branch implementation candidate**. No live remote MCP credential handshake, private GitLab repository read, or GitLab write has been executed by this change.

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

The low-level transport pins those endpoints in code. It does not accept arbitrary caller-supplied URLs, follows no redirects, retries no operation, stores no credential and requires a trusted server-side `authorize` callback for initialization, tool discovery and each tool call.

## Initial allowlist

### TinyFish

Allowed: `search`, `fetch_content`.

Not allowed: browser automation, browser-session changes, profile changes, monitors, cancellation, account changes or any other tool. Browser automation can cause external side effects, so it must be proposed and request-bound-approved in a later execution phase.

### GitLab

The transport exposes a read-only subset of GitLab's `meta`, `core`, `merge_requests`, `work_items`, `repository`, `ci` and `wikis` toolsets. The composition bridge maps only a narrower set of read capabilities: project metadata, repository file/tree, branches, commits, merge-request lists, pipelines and work items.

It excludes project creation/updates, commits, branch creation, merge-request creation/approval/merge, pipeline mutation, notes and other writes. The allowlist filters the remote `tools/list` result and is checked again before `tools/call`. A provider cannot expand its local permission by advertising more tools.

## KRATT orchestrator composition

`packages/kratt-orchestrator/src/adapters/remote-mcp-readonly.mjs` implements the transport and provider tool allowlists.

`packages/kratt-orchestrator/src/adapters/remote-mcp-bridge.mjs` registers both providers through the existing `createOrchestrator` contract. It does not implement a second policy engine or call a remote tool directly from the UI.

- Every adapter is registered with `permissions.write=false` and no write handler.
- `connect(providerId)` moves the adapter from `DISCOVERED` to `CONNECTED_UNVERIFIED`, negotiates MCP, lists tools, then asks the host for trusted verification evidence before requesting `VERIFIED_READ_ONLY`.
- Promotion is performed by the existing `orchestrator.transitionAdapter`; the host's `verifyAdapterEvidence` callback remains authoritative. A caller-claimed verifier ID alone is not proof.
- Reads are routed through `orchestrator.executeRead`, so calls are blocked until the adapter reaches `VERIFIED_READ_ONLY`.
- Failed authentication, scope checks, negotiation, or trusted verification leaves the adapter in `ERROR`.
- The bridge accepts no browser action and no write operation.

The composition host must create the orchestrator with deployment-owned `verifyAdapterEvidence`, provide an `authorize` callback backed by trusted identity, task/resource scope and KRATT's existing request-bound approval policy, and supply credentials through a server-side token broker. The local dev server currently creates its orchestrator without those trusted callbacks; this PR does not silently turn on external live connectors in the local UI.

## Authentication

The transport accepts an injected asynchronous access-token provider. Tokens are retrieved at request time, added only to the outgoing Authorization header and never retained as a token string, written to disk or included in errors.

GitLab documents OAuth access tokens with the `mcp` scope or fine-grained personal access tokens with the MCP tool resource and Execute permission. Legacy PATs, project access tokens and group access tokens are not accepted by its MCP server. OAuth dynamic client registration and user consent are the preferred next integration step; the current adapter does not implement that interactive OAuth flow.

The TinyFish hosted endpoint uses its hosted MCP authentication flow. The adapter can receive a token from a host-owned credential provider, but does not implement the OAuth browser handshake itself.

## Authorization contract

The orchestration host supplies `authorize({ providerId, operation, argsDigest })`. It must derive principal, task, operation, resource scope and request-bound approval from trusted server context and call the existing KRATT policy/approval layer. Client-supplied arguments are reduced to a canonical SHA-256 digest for that check.

Expected lifecycle:

1. `DISCOVERED`
2. `CONNECTED_UNVERIFIED`
3. `VERIFIED_READ_ONLY` only after successful handshake, tool-discovery checks and trusted live-source verification.
4. Read operations remain read-only.
5. Writes require a separate adapter contract, policy operation, request-bound approval, replay protection, durable audit event and explicit human authorization. This feature does not implement or enable that stage.

## Validation boundary

Mocked transport tests verify protocol negotiation, session handling, allowlist enforcement, policy callback enforcement, GitLab authorization header injection, safe 401/403 mapping and argument rejection. Composition tests verify registration into the existing orchestrator, blocked reads before verification, trusted promotion, read provenance, GitLab token injection and denied writes.

These tests do **not** prove that GitLab or TinyFish credentials are configured, that either private repository has been read, or that any remote mutation can safely run. GitHub CI currently exposes unrelated existing syntax defects in core test/runtime modules; see the draft PR for the exact failure set and validation status.

## References

- TinyFish MCP server: https://github.com/tinyfish-io/tinyfish-mcp-server
- TinyFish hosted endpoint: https://agent.tinyfish.ai/mcp
- GitLab MCP server: https://docs.gitlab.com/user/model_context_protocol/mcp_server/
- GitLab MCP tools: https://docs.gitlab.com/user/model_context_protocol/mcp_server_tools/
