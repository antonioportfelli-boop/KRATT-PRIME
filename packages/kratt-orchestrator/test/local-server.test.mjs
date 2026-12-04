import test from "node:test";
import assert from "node:assert/strict";
import { createLocalServer } from "../src/local-server.mjs";

test("local server serves UI and loopback-only health/state APIs", async () => {
  const app = createLocalServer({ port: 0, host: "127.0.0.1" });
  const address = await app.listen();
  const origin = `http://127.0.0.1:${address.port}`;
  try {
    const healthResponse = await fetch(`${origin}/api/health`);
    assert.equal(healthResponse.status, 200);
    const health = await healthResponse.json();
    assert.equal(health.mode, "local-development");
    assert.equal(health.externalConnections, false);
    assert.equal(health.externalWrites, false);

    const page = await fetch(origin);
    assert.equal(page.status, 200);
    assert.match(await page.text(), /KRATT PRIME — Intelligence Operations/);

    const state = await (await fetch(`${origin}/api/state`)).json();
    assert.equal(state.adapters.length, 5);
    assert.ok(state.adapters.every(adapter => adapter.state === "DISCOVERED"));

    const verification = await (await fetch(`${origin}/api/verify`)).json();
    assert.equal(verification.status, "OK");
    assert.equal(verification.eventCount, 5);
  } finally {
    await app.close();
  }
});

test("local server accepts bounded intake and rejects malformed source contracts", async () => {
  const app = createLocalServer({ port: 0, host: "127.0.0.1" });
  const address = await app.listen();
  const origin = `http://127.0.0.1:${address.port}`;
  try {
    const accepted = await fetch(`${origin}/api/intake`, {
      method:"POST",
      headers:{ "Content-Type":"application/json" },
      body:JSON.stringify({ label:"Baltic infrastructure watch", sourceType:"rss_atom" }),
    });
    assert.equal(accepted.status, 201);
    const result = await accepted.json();
    assert.equal(result.intake.networkAccess, false);

    const rejected = await fetch(`${origin}/api/intake`, {
      method:"POST",
      headers:{ "Content-Type":"application/json" },
      body:JSON.stringify({ label:"Live Telegram poll", sourceType:"telegram_live" }),
    });
    assert.equal(rejected.status, 400);
  } finally {
    await app.close();
  }
});

test("local server refuses non-loopback bind addresses", () => {
  assert.throws(() => createLocalServer({ host:"0.0.0.0" }), /LOCAL_SERVER_MUST_BIND_LOOPBACK/);
});


test("local intake automatically segments supplied text and records provenance metadata", async () => {
  const app = createLocalServer({ port: 0, host: "127.0.0.1" });
  const address = await app.listen();
  const origin = `http://127.0.0.1:${address.port}`;
  try {
    const response = await fetch(`${origin}/api/intake`, {
      method:"POST",
      headers:{ "Content-Type":"application/json" },
      body:JSON.stringify({
        label:"Evidence segmentation pilot",
        sourceType:"manual_url",
        sourceUrl:"https://example.test/brief",
        content:"First paragraph contains a supported statement.\n\nSecond paragraph contains a separate unreviewed statement.",
      }),
    });
    assert.equal(response.status, 201);
    const payload = await response.json();
    assert.equal(payload.segmentation.segmentCount, 2);
    assert.equal(payload.segmentation.segments[0].reviewState, "UNREVIEWED");
    assert.equal(payload.segmentation.segments[0].sourceId, payload.intake.sourceId);

    const state = await (await fetch(`${origin}/api/state`)).json();
    assert.equal(state.segmentations.length, 1);
    assert.equal(state.journal.at(-1).type, "KNOWLEDGE_SEGMENTED");
    assert.equal(state.journal.at(-1).source, payload.intake.sourceId);
  } finally {
    await app.close();
  }
});

test("invalid segmentation input is rejected before an intake is recorded", async () => {
  const app = createLocalServer({ port: 0, host: "127.0.0.1" });
  const address = await app.listen();
  const origin = `http://127.0.0.1:${address.port}`;
  try {
    const response = await fetch(`${origin}/api/intake`, {
      method:"POST",
      headers:{ "Content-Type":"application/json" },
      body:JSON.stringify({
        label:"Invalid text",
        sourceType:"manual_url",
        content:"   ",
      }),
    });
    assert.equal(response.status, 400);
    const state = await (await fetch(`${origin}/api/state`)).json();
    assert.equal(state.intakes.length, 0);
  } finally {
    await app.close();
  }
});


test("local server wires an injected JACKBOT provider host through its fabric and lifecycle", async () => {
  const calls = [];
  const providerHost = {
    fabric: {
      async open() { calls.push("fabric.open"); },
      snapshot() {
        return {
          status: "CONFIGURED_UNVERIFIED",
          summary: { connections: 14, verifiedReadConnections: 0, bindings: 14, readyBindings: 0 },
          connections: [],
          bindings: [],
        };
      },
    },
    async open() { calls.push("host.open"); },
    snapshot() {
      return { state: "READY_FOR_TEST", configured: true, externalConnections: false, externalWrites: false };
    },
    async runOnce() { calls.push("runOnce"); return { status: "OK", events: 0 }; },
    async start() { calls.push("start"); return { status: "STARTED" }; },
    async stop() { calls.push("stop"); return { status: "STOPPED" }; },
  };
  const app = createLocalServer({
    port: 0,
    host: "127.0.0.1",
    jackbotProviderHost: providerHost,
    authorizeRuntimeControl: async () => true,
  });
  const address = await app.listen();
  const origin = `http://127.0.0.1:${address.port}`;
  try {
    const health = await (await fetch(`${origin}/api/health`)).json();
    assert.equal(health.integrationFabric.bindings, 14);
    assert.equal(health.providerRuntime.state, "READY_FOR_TEST");

    const runtime = await (await fetch(`${origin}/api/jackbot/runtime`)).json();
    assert.equal(runtime.state, "READY_FOR_TEST");

    const run = await fetch(`${origin}/api/jackbot/runtime/run`, { method: "POST" });
    assert.equal(run.status, 200);
    assert.equal((await run.json()).events, 0);

    const start = await fetch(`${origin}/api/jackbot/runtime/start`, { method: "POST" });
    assert.equal(start.status, 200);
    const stop = await fetch(`${origin}/api/jackbot/runtime/stop`, { method: "POST" });
    assert.equal(stop.status, 200);
  } finally {
    await app.close();
  }
  assert.deepEqual(calls, ["fabric.open", "host.open", "runOnce", "start", "stop", "stop"]);
});

test("local server refuses ambiguous JACKBOT runtime and provider-host injection", () => {
  const runtime = { open() {}, snapshot() {}, runOnce() {}, start() {}, stop() {} };
  const providerHost = {
    ...runtime,
    fabric: { open() {}, snapshot() {} },
  };
  assert.throws(
    () => createLocalServer({ jackbotRuntime: runtime, jackbotProviderHost: providerHost }),
    /LOCAL_SERVER_JACKBOT_RUNTIME_SOURCE_AMBIGUOUS/,
  );
});


test("closing before listen does not stop a provider runtime that the server never opened", async () => {
  const calls = [];
  const runtime = {
    fabric: { async open() {}, snapshot() { return { status: "READY", summary: { connections: 0, verifiedReadConnections: 0, bindings: 0, readyBindings: 0 }, connections: [], bindings: [] }; } },
    async open() { calls.push("open"); },
    snapshot() { return { state: "STOPPED", configured: true, externalWrites: false }; },
    async runOnce() { return { status: "OK" }; },
    async start() { return { state: "RUNNING" }; },
    async stop() { calls.push("stop"); return { state: "STOPPED" }; },
  };
  const app = createLocalServer({ port: 0, host: "127.0.0.1", jackbotProviderHost: runtime });
  await app.close();
  assert.deepEqual(calls, []);
});

test("listen failure rolls back an injected runtime exactly once", async () => {
  const blocker = createLocalServer({ port: 0, host: "127.0.0.1" });
  const address = await blocker.listen();
  const calls = [];
  const runtime = {
    fabric: { async open() {}, snapshot() { return { status: "READY", summary: { connections: 0, verifiedReadConnections: 0, bindings: 0, readyBindings: 0 }, connections: [], bindings: [] }; } },
    async open() { calls.push("open"); },
    snapshot() { return { state: "READY", configured: true, externalWrites: false }; },
    async runOnce() { return { status: "OK" }; },
    async start() { return { state: "RUNNING" }; },
    async stop() { calls.push("stop"); return { state: "STOPPED" }; },
  };
  const app = createLocalServer({ port: address.port, host: "127.0.0.1", jackbotProviderHost: runtime });
  try {
    await assert.rejects(app.listen(), error => error?.code === "EADDRINUSE");
    assert.deepEqual(calls, ["open", "stop"]);
  } finally {
    await app.close();
    await blocker.close();
  }
  assert.deepEqual(calls, ["open", "stop"]);
});


test("repeated listen calls return the existing address without reopening or stopping runtime", async () => {
  const calls = [];
  const runtime = {
    fabric: { async open() {}, snapshot() { return { status: "READY", summary: { connections: 0, verifiedReadConnections: 0, bindings: 0, readyBindings: 0 }, connections: [], bindings: [] }; } },
    async open() { calls.push("open"); },
    snapshot() { return { state: "READY", configured: true, externalWrites: false }; },
    async runOnce() { return { status: "OK" }; },
    async start() { return { state: "RUNNING" }; },
    async stop() { calls.push("stop"); return { state: "STOPPED" }; },
  };
  const app = createLocalServer({ port: 0, host: "127.0.0.1", jackbotProviderHost: runtime });
  try {
    const first = await app.listen();
    const second = await app.listen();
    assert.deepEqual(second, first);
    assert.deepEqual(calls, ["open"]);
  } finally {
    await app.close();
  }
  assert.deepEqual(calls, ["open", "stop"]);
});
