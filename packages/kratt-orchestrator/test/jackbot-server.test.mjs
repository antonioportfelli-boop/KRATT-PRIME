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


function providerHostFixture() {
  const calls = { open: 0, run: 0, start: 0, stop: 0 };
  const fabric = {
    async open() { },
    snapshot() {
      return { status: "READY", connections: [], bindings: [], summary: {
        connections: 0, verifiedReadConnections: 0, bindings: 0, readyBindings: 0,
      } };
    },
  };
  const host = {
    fabric,
    async open() { calls.open += 1; },
    snapshot() { return { state: "STOPPED", configured: true, externalWrites: false }; },
    async runOnce() { calls.run += 1; return { status: "OK" }; },
    async start() { calls.start += 1; return { state: "RUNNING" }; },
    async stop() { calls.stop += 1; return { state: "STOPPED" }; },
  };
  return { host, calls };
}

test("runtime control endpoints fail closed without an operator authorizer", async () => {
  const { host, calls } = providerHostFixture();
  const app = createLocalServer({
    port: 0,
    host: "127.0.0.1",
    jackbotProviderHost: host,
  });
  const address = await app.listen();
  const origin = "http://127.0.0.1:" + address.port;
  try {
    for (const route of ["/run", "/start", "/stop"]) {
      const response = await fetch(origin + "/api/jackbot/runtime" + route, { method: "POST" });
      assert.equal(response.status, 403);
      const body = await response.json();
      assert.equal(body.reason, "JACKBOT_RUNTIME_CONTROL_DENIED");
    }
    assert.deepEqual({ run: calls.run, start: calls.start }, { run: 0, start: 0 });
  } finally {
    await app.close();
  }
});

test("runtime control endpoints require an explicit host authorization decision", async () => {
  const { host, calls } = providerHostFixture();
  const decisions = [];
  const app = createLocalServer({
    port: 0,
    host: "127.0.0.1",
    jackbotProviderHost: host,
    authorizeRuntimeControl: async ({ action, headers }) => {
      decisions.push(action);
      return headers.authorization === "Bearer local-operator";
    },
  });
  const address = await app.listen();
  const origin = "http://127.0.0.1:" + address.port;
  try {
    for (const [route, expectedStatus] of [["run", 200], ["start", 200], ["stop", 200]]) {
      const response = await fetch(origin + "/api/jackbot/runtime/" + route, {
        method: "POST",
        headers: { authorization: "Bearer local-operator" },
      });
      assert.equal(response.status, expectedStatus);
    }
    assert.deepEqual(decisions, ["run", "start", "stop"]);
    assert.deepEqual({ run: calls.run, start: calls.start }, { run: 1, start: 1 });
    assert.equal(calls.stop, 1);
  } finally {
    await app.close();
  }
});

test("runtime control authorizer exceptions are redacted and denied", async () => {
  const { host, calls } = providerHostFixture();
  const app = createLocalServer({
    port: 0,
    host: "127.0.0.1",
    jackbotProviderHost: host,
    authorizeRuntimeControl: async () => { throw new Error("private operator token detail"); },
  });
  const address = await app.listen();
  try {
    const response = await fetch("http://127.0.0.1:" + address.port + "/api/jackbot/runtime/start", { method: "POST" });
    assert.equal(response.status, 403);
    const text = await response.text();
    assert.equal(text.includes("private operator token detail"), false);
    assert.equal(calls.start, 0);
  } finally {
    await app.close();
  }
});
