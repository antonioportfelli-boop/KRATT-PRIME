import test from "node:test";
import assert from "node:assert/strict";
import { createPostgresOutboxStore } from "../../kratt-core/src/postgres-outbox-store.mjs";
import { createPostgresOpenAIInferenceHost } from "../src/host/openai-inference-postgres.mjs";

function recordingPool() {
  const calls = [];
  return {calls, async connect() { throw new Error("UNEXPECTED_TRANSACTION"); },
    async query(sql,args) { calls.push({sql,args}); return {rows:[]}; }};
}

test("claim partition is parameterized, fixed by host, and applies to both claim methods", async () => {
  const pool = recordingPool();
  const store = createPostgresOutboxStore(pool,{claimProvider:"openai"});
  await store.claimOutbox({workerId:"worker",provider:"github",claimProvider:null});
  await store.claimOutboxById({outboxId:"foreign-id",workerId:"worker",provider:"github"});
  assert.equal(pool.calls.length,2);
  for (const {sql,args} of pool.calls) {
    assert.match(sql,/AND provider=\$5/);
    assert.equal(args.length,5);
    assert.equal(args[4],"openai");
    assert.ok(sql.indexOf("AND provider=$5") < sql.indexOf("FOR UPDATE SKIP LOCKED"));
  }
});

test("legacy shared store excludes protected OpenAI tasks", async () => {
  const pool = recordingPool(), store = createPostgresOutboxStore(pool);
  await store.claimOutbox({workerId:"worker"});
  await store.claimOutboxById({workerId:"worker",outboxId:"row"});
  for (const {sql,args} of pool.calls) {
    assert.match(sql,/AND provider<>\$5/);
    assert.equal(args.length,5);
    assert.equal(args[4],"openai");
  }
});

test("invalid claim scope fails before touching the database", () => {
  const pool = recordingPool();
  for (const claimProvider of ["", "openai' OR TRUE", [], false, 1])
    assert.throws(()=>createPostgresOutboxStore(pool,{claimProvider}),/OUTBOX_CLAIM_PROVIDER_INVALID/);
  assert.equal(pool.calls.length,0);
});

test("disabled inference host cannot create a worker and does not touch the database", async () => {
  const pool = recordingPool(), host = createPostgresOpenAIInferenceHost({pool});
  assert.throws(()=>host.createWorker({workerId:"worker"}),/OPENAI_INFERENCE_DISABLED/);
  assert.equal((await host.adapter.dispatch()).code,"OPENAI_INFERENCE_DISABLED");
  assert.deepEqual(await host.store.claimOutbox({workerId:"worker"}),[]);
  assert.equal(await host.store.claimOutboxById({workerId:"worker",outboxId:"row"}),null);
  assert.equal(pool.calls.length,0);
});

test("enablement still requires trusted authorities", () => {
  const pool = recordingPool();
  assert.throws(()=>createPostgresOpenAIInferenceHost({pool,enabled:true,workerActorId:"worker"}),/OPENAI_TRANSACTION_AUTHORITIES_REQUIRED/);
  assert.equal(pool.calls.length,0);
});
