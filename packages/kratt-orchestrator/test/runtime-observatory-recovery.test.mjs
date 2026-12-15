import { strict as assert } from "node:assert";
import { test } from "node:test";
import { createRuntimeObservatoryApi } from "../src/runtime-observatory-api.mjs";
import { createRuntimeObservatoryHttpAdapter } from "../src/runtime-observatory-http-adapter.mjs";

function testApi() {
  const reads = [];
  const api = createRuntimeObservatoryApi({
    authorizeRead: ({principal}) => principal?.id === "reviewer",
    store: {
      listOperations: async () => [], getOperation: async () => null,
      summarizeModules: async () => [], verifyChain: async () => ({ ok: true }),
      listEvents: async (id, options) => {
        reads.push({ id, ...options });
        return [{ sequence: 10, event_id: "event-10", event: { status: "running" }, hash: "internal" }];
      },
    },
  });
  return { api, reads };
}

test("first page does not require a cursor; continuation is bounded and observer output excludes the chain hash", async () => {
  const { api, reads } = testApi();
  const http = createRuntimeObservatoryHttpAdapter({ api, resolvePrincipal: () => ({ id: "reviewer" }) });
  const path = "/observatory/operations/op-1/events";
  const first = await http.handle({ method: "GET", url: path });
  assert.equal(first.statusCode, 200);
  assert.deepEqual(first.body.data, [{ sequence: 10, event_id: "event-10", event: { status: "running" } }]);
  const next = await http.handle({ method: "GET", url: path + "?limit=1&before_sequence=11" });
  assert.equal(next.statusCode, 200);
  assert.equal(next.body.next_before_sequence, 10);
  assert.deepEqual(reads, [
    { id: "op-1", limit: 100, beforeSequence: undefined },
    { id: "op-1", limit: 1, beforeSequence: 11 },
  ]);
});

test("repeated query keys are rejected before journal reads", async () => {
  const { api, reads } = testApi();
  const http = createRuntimeObservatoryHttpAdapter({ api, resolvePrincipal: () => ({ id: "reviewer" }) });
  const reply = await http.handle({ method: "GET", url: "/observatory/operations/op/events?limit=1&limit=2" });
  assert.equal(reply.statusCode, 400);
  assert.deepEqual(reads, []);
});
