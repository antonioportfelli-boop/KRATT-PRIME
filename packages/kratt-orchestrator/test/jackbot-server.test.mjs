import test from "node:test";
import assert from "node:assert/strict";
import { createLocalServer } from "../src/local-server.mjs";

test("local KRATT console exposes JACKBOT health and observes live journal events", async () => {
  const app = createLocalServer({ port: 0, host: "127.0.0.1" });
  const address = await app.listen();
  const origin = `http://127.0.0.1:${address.port}`;
  try {
    const health = await (await fetch(`${origin}/api/health`)).json();
    assert.equal(health.jackbot, "RUNNING");

    const before = await (await fetch(`${origin}/api/jackbot`)).json();
    assert.equal(before.name, "JACKBOT");
    assert.equal(before.mode, "OBSERVE_ONLY");
    assert.equal(before.externalConnections, false);
    assert.equal(before.externalWrites, false);
    assert.equal(before.metrics.acceptedEvents, 5);

    const intake = await fetch(`${origin}/api/intake`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ label: "JACKBOT live observer fixture", sourceType: "manual_url" }),
    });
    assert.equal(intake.status, 201);

    const after = await (await fetch(`${origin}/api/jackbot`)).json();
    assert.equal(after.metrics.acceptedEvents, 6);
    assert.equal(after.lastSequence, 6);
    assert.equal(after.recentEvents.at(-1).type, "LOCAL_INTAKE_RECORDED");
  } finally {
    await app.close();
  }
});
