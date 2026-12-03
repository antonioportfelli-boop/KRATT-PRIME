# JACKBOT ChatGPT information bridge

## Current implementation contract

jackbot-information-api.mjs provides a framework-independent GET-only handler. It does not open a socket, authenticate tokens by itself, or publish data. The host must inject:
- authenticate({ headers, method, pathname, correlationId }): verify a bearer or other approved credential and return an authenticated principal plus scopes.
- consumeRateLimit({ principalRef, pathname, correlationId }): enforce a per-principal limit.
- status, source, analysis and metrics readers.
- already-open durable event and report stores.

The API requires jackbot:read for all data. Security findings additionally require jackbot:security:read. Non-GET methods return 405. Response objects are redacted again at the API boundary and include a correlation ID. Event data is normalized metadata; raw provider payloads must remain in the protected evidence/result store.

The local KRATT console accepts an injected jackbotInformationApi.handle implementation. When none is injected, the information routes return 503 JACKBOT_INFORMATION_API_NOT_CONFIGURED. The console is loopback-only by default. A remote deployment must separately provide TLS, network policy, authentication and rate limiting.

## Read routes

- GET /api/jackbot/health
- GET /api/jackbot/status
- GET /api/jackbot/sources
- GET /api/jackbot/events
- GET /api/jackbot/reports
- GET /api/jackbot/reports/latest
- GET /api/jackbot/reports/{reportId}
- GET /api/jackbot/analysis/latest
- GET /api/jackbot/findings
- GET /api/jackbot/changes
- GET /api/jackbot/blockers
- GET /api/jackbot/metrics
- GET /api/jackbot/security/findings (extra security scope)

List routes support bounded pagination; event reads can also filter by provider, source ID, event type and time range. The API never accepts a caller-supplied URL, repository write instruction, SQL statement or shell command.

## MCP-compatible fixed read-tool adapter

jackbot-mcp-read-tools.mjs defines a fixed tool registry:
- jackbot_get_system_status
- jackbot_get_latest_report
- jackbot_get_daily_report
- jackbot_get_project_report
- jackbot_get_repository_changes
- jackbot_get_ci_health
- jackbot_get_integration_health
- jackbot_get_security_findings
- jackbot_get_open_blockers
- jackbot_get_recommended_next_actions

The adapter calls a host-supplied fixed get(path, query) transport. It has no arbitrary URL, shell, SQL or write operation. The security tool separately asks the host scope checker for jackbot:security:read.

This is a tool contract/adapter, not a deployed MCP network server. The JSON-RPC transport, public endpoint, credential registration and ChatGPT connector configuration remain explicit host/infrastructure work.

## Explicit retrieval fallback

Until a supported connector is configured and verified, the operator must explicitly retrieve the newest redacted JSON/Markdown report through the authorized repository or API connector and provide it in the active ChatGPT conversation. No background push or automatic conversation ingestion is implied.

## Readiness checklist

- [ ] Trusted authentication verifies a real principal and binds it to scopes.
- [ ] Per-principal rate limiter is configured.
- [ ] Event/report stores open from durable host-managed paths.
- [ ] API host is reachable only over approved TLS/network boundaries.
- [ ] API contract tests pass.
- [ ] Connector registration uses the fixed tools only.
- [ ] A retrieval call returns a real report with freshness and evidence references.
- [ ] Unauthorized, expired and cross-project requests are rejected.
- [ ] No provider payloads, credentials or secrets reach the ChatGPT-facing response.
