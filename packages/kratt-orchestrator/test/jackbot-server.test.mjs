import { createOrchestrator } from '../src/orchestrator.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createLocalServer } from '../src/local-server.mjs';

test('local KRATT console exposes JACKBOT health, bindings and live journal events', async () => {
  const app = createLocalServer({ port: 0, host: '127.0.0.1' });
  const address = await app.listen();
  const origin = 'http://127.0.0.1:' + address.port;
  try {
    const health = await (await fetch(origin + '/api/health')).json();
    assert.equal(health.jackbot, 'RUNNING');
    assert.equal(health.externalConnections, false);
    assert.equal(health.externalWrites, false);
    assert.equal(health.integrationFabric.connections, 2);
    assert.equal(health.integrationFabric.bindings, 14);
    assert.equal(health.integrationFabric.verifiedReadConnections, 0);

    const before = await (await fetch(origin + '/api/jackbot')).json();
    assert.equal(before.name, 'JACKBOT');
    assert.equal(before.mode, 'OBSERVE_ONLY');
    assert.equal(before.externalConnections, false);
    assert.equal(before.externalWrites, false);
    assert.equal(before.metrics.acceptedEvents, 5);
    assert.equal(before.integrationFabric.summary.bindings, 14);

    const connectionList = await (await fetch(origin + '/api/jackbot/connections')).json();
    assert.equal(connectionList.connections.length, 2);
    assert.ok(connectionList.connections.every(item => item.state === 'DISCOVERED'));
    const bindingList = await (await fetch(origin + '/api/jackbot/bindings')).json();
    assert.equal(bindingList.bindings.length, 14);
    assert.ok(bindingList.bindings.every(item => item.active === false));

    const runtime = await (await fetch(origin + '/api/jackbot/runtime')).json();
    assert.equal(runtime.state, 'NOT_CONFIGURED');
    const run = await fetch(origin + '/api/jackbot/runtime/run', { method: 'POST' });
    assert.equal(run.status, 503);
    const unavailable = await fetch(origin + '/api/jackbot/status');
    assert.equal(unavailable.status, 503);

    const intake = await fetch(origin + '/api/intake', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ label: 'JACKBOT live observer fixture', sourceType: 'manual_url' }),
    });
    assert.equal(intake.status, 201);

    const after = await (await fetch(origin + '/api/jackbot')).json();
    assert.equal(after.metrics.acceptedEvents, 6);
    assert.equal(after.lastSequence, 6);
    assert.equal(after.recentEvents.at(-1).type, 'LOCAL_INTAKE_RECORDED');
  } finally {
    await app.close();
  }
});

test('local server can share provider host orchestrator and inject authenticated JACKBOT information API', async () => {
  const shared = createOrchestrator();
  const api = {
    async handle({ method, pathname }) {
      if (method !== 'GET') return { status: 405, body: { error: 'READ_ONLY' } };
      if (pathname !== '/api/jackbot/status') return { status: 404, body: { error: 'NOT_FOUND' } };
      return { status: 200, body: { state: 'AUTHENTICATED_READ_ONLY' } };
    },
  };
  const app = createLocalServer({
    port: 0, host: '127.0.0.1',
    orchestrator: shared,
    jackbotInformationApi: api,
  });
  const address = await app.listen();
  const origin = 'http://127.0.0.1:' + address.port;
  try {
    const intake = await fetch(origin + '/api/intake', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ label: 'shared host journal', sourceType: 'manual_url' }),
    });
    assert.equal(intake.status, 201);
    const events = await (await fetch(origin + '/api/events')).json();
    const jackbot = await (await fetch(origin + '/api/jackbot')).json();
    assert.equal(events.events.at(-1).type, 'LOCAL_INTAKE_RECORDED');
    assert.equal(jackbot.recentEvents.at(-1).type, 'LOCAL_INTAKE_RECORDED');
    assert.equal(shared.snapshot().journal.at(-1).type, 'LOCAL_INTAKE_RECORDED');
    const status = await (await fetch(origin + '/api/jackbot/status')).json();
    assert.equal(status.state, 'AUTHENTICATED_READ_ONLY');
  } finally {
    await app.close();
  }
});
