import test from 'node:test';
import assert from 'node:assert/strict';
import { createJackbotReadTools } from '../src/jackbot-mcp-read-tools.mjs';

test('MCP-compatible tool contract exposes only fixed read tools', async () => {
  const calls = [];
  const tools = createJackbotReadTools({
    get: async (path, query = {}) => { calls.push({ path, query }); return { data: { findings: [] } }; },
  });
  assert.equal(tools.mode, 'READ_ONLY');
  assert.equal(tools.listTools().length, 10);
  assert.ok(tools.listTools().every(tool => tool.readOnly));
  await tools.callTool('jackbot_get_system_status');
  await tools.callTool('jackbot_get_daily_report');
  assert.deepEqual(calls.map(item => item.path), ['/api/jackbot/status', '/api/jackbot/reports/latest']);
});

test('tool adapter blocks arbitrary routes, extra args and unauthorized security access', async () => {
  const tools = createJackbotReadTools({
    get: async () => ({ data: {} }),
    requireScopes: async () => false,
  });
  await assert.rejects(() => tools.callTool('jackbot_get_system_status', { url: 'https://example.com' }), /JACKBOT_TOOL_ARGUMENTS_INVALID/);
  await assert.rejects(() => tools.callTool('arbitrary_http_get', { url: 'https://example.com' }), /JACKBOT_TOOL_ARGUMENTS_INVALID|JACKBOT_TOOL_NOT_FOUND/);
  await assert.rejects(() => tools.callTool('jackbot_get_security_findings'), /JACKBOT_TOOL_SECURITY_SCOPE_REQUIRED/);
  await assert.rejects(() => tools.callTool('jackbot_get_repository_changes', { sourceId: '../admin' }), /JACKBOT_TOOL_SOURCE_ID_INVALID/);
});
