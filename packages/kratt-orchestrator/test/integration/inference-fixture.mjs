import { createHash, randomUUID } from "node:crypto";
import { Pool } from "pg";
import { createPostgresOpenAIInferenceHost } from "../../src/host/openai-inference-postgres.mjs";
import { prepareOpenAIResponsesRequest } from "../../src/adapters/openai-responses-contract.mjs";
import { canonicalTaskDigest } from "../../../kratt-core/src/policy.mjs";
import { createOutboxWorker } from "../../../kratt-core/src/outbox-worker.mjs";

export const limits = {allowedModels: ["fixture-model"], maxInputBytes: 128, maxOutputTokens: 32};
const input = {model: "fixture-model", input: "local fixture", maxOutputTokens: 16};
const requestDigest = prepareOpenAIResponsesRequest(input, limits).requestDigest;
const hash = value => "sha256:" + createHash("sha256").update(value).digest("hex");

export function poolFor(schema) {
  const url = new URL(process.env.KRATT_INFERENCE_TEST_DATABASE_URL);
  if (url.protocol !== "postgresql:" || url.hostname !== "127.0.0.1" || url.pathname !== "/kratt_inference_test" ||
      url.search || !/^test_[0-9a-f]{32}$/.test(schema)) throw new Error("DISPOSABLE_LOCAL_TEST_DATABASE_REQUIRED");
  return new Pool({connectionString: url.href, options: "-c search_path=" + schema});
}

// These tables stand in for business authorities only in a disposable test schema.
// The lease, fence, audit and intent tables are the real repository migrations.
export const fixtureSQL = `
  CREATE TABLE budget (id text PRIMARY KEY, remaining bigint, spent bigint DEFAULT 0, blocked boolean DEFAULT false);
  INSERT INTO budget(id,remaining) VALUES('sandbox',48);
  CREATE TABLE reservations (id text PRIMARY KEY, trace uuid UNIQUE, price text, amount bigint, state text);
  CREATE TABLE receipts (trace uuid PRIMARY KEY, digest text, provider_id text, evidence jsonb);
  CREATE TABLE events (trace uuid, type text, PRIMARY KEY(trace,type));
  CREATE TABLE provider_calls (trace uuid);
`;
export function build(pool, overrides = {}, fetchImpl) {
  const authorities = {
    loadInput: async () => input,
    authorizeInference: async b => ({decision:"ALLOW", principalRef:b.principalRef, requestDigest:b.requestDigest,
      taskDigest:b.taskDigest, accountRef:"sandbox", authorizationRef:"approval", inputTokenCeiling:32}),
    resolveCredential: async () => "local-fixture-value",
    confirmAuthorization: async () => true,
    async reserveWorstCase(tx, b) {
      const worst = b.inputTokenCeiling + b.maxOutputTokens;
      const result = await tx.query("UPDATE budget SET remaining=remaining-$1 WHERE id=$2 AND remaining >= $1 AND NOT blocked",
        [worst, b.accountRef]);
      if (!result.rowCount) return {status:"DENIED"};
      const reservationId = randomUUID();
      await tx.query("INSERT INTO reservations VALUES ($1,$2,'price-v1',$3,'RESERVED')",
        [reservationId, b.clientRequestId, worst]);
      return {status:"RESERVED", reservationId, priceSnapshotRef:"price-v1"};
    },
    async quoteUsage(tx, {binding:b, result}) {
      const row = (await tx.query("SELECT amount,price FROM reservations WHERE id=$1 AND trace=$2 AND state='RESERVED'",
        [b.reservationId,b.clientRequestId])).rows[0];
      return {reservationId:b.reservationId, priceSnapshotRef:row.price, reservedMicrounits:row.amount,
        actualMicrounits:String(result.usage.totalTokens)};
    },
    async settleUsage(tx, {binding:b, quote:q}) {
      await tx.query("UPDATE budget SET remaining=remaining+$1::bigint-$2::bigint, spent=spent+$2 WHERE id=$3",
        [q.reservedMicrounits,q.actualMicrounits,b.accountRef]);
      await tx.query("UPDATE reservations SET state='SETTLED' WHERE id=$1",[b.reservationId]);
      return {status:"SETTLED", reservationId:b.reservationId, settledMicrounits:q.actualMicrounits};
    },
    async recordEvidence(tx, {binding:b, result, providerRequestId, evidence, receiptDigest}) {
      await tx.query("INSERT INTO receipts VALUES ($1,$2,$3,$4)", [b.clientRequestId,receiptDigest,providerRequestId,evidence]);
      return {status:"VERIFIED",requestDigest:b.requestDigest,responseDigest:result.responseDigest,
        reservationId:b.reservationId,clientRequestId:b.clientRequestId,receiptDigest};
    },
    async holdReservation(tx, {binding:b, state}) {
      return (await tx.query("UPDATE reservations SET state=$2 WHERE id=$1 AND state='RESERVED'",[b.reservationId,state])).rowCount === 1;
    },
    async blockPricing(tx) { return (await tx.query("UPDATE budget SET blocked=true WHERE id='sandbox'")).rowCount === 1; },
    async appendEvent(tx, e) {
      return (await tx.query("INSERT INTO events VALUES($1,$2)",[e.clientRequestId,e.type])).rowCount === 1;
    },
    authorizeReconciliation: async (_tx, {principalRef}) => principalRef === "operator",
    async resolveReconciliation(tx, {binding:b, proofRef}) {
      if (proofRef !== "fixture-proof-no-charge") return {status:"DENIED"};
      const row = (await tx.query("UPDATE reservations SET state='RELEASED' WHERE id=$1 AND state='UNCERTAIN' RETURNING amount",
        [b.reservationId])).rows[0];
      if (!row) return {status:"DENIED"};
      await tx.query("UPDATE budget SET remaining=remaining+$1 WHERE id=$2",[row.amount,b.accountRef]);
      return {status:"RELEASED_NO_CHARGE", proofRef, reservationId:b.reservationId, requestDigest:b.requestDigest,
        clientRequestId:b.clientRequestId,receiptDigest:hash(proofRef + b.clientRequestId)};
    },
    ...overrides
  };
  const adapterHost = createPostgresOpenAIInferenceHost({pool, enabled:true, authorities, limits, workerActorId:"worker-actor",
    fetchImpl: fetchImpl ?? (async (_url, init) => {
      await pool.query("INSERT INTO provider_calls VALUES($1)",[init.headers["X-Client-Request-Id"]]);
      return reply();
    })});
  const worker = (workerId = "worker-one") => createOutboxWorker({store:adapterHost.store,
    adapters:{openai:adapterHost.adapter},workerId,actorId:"worker-actor"});
  return {...adapterHost, worker};
}

export function reply() {
  return new Response(JSON.stringify({object:"response",id:"resp_fixture",model:input.model,status:"completed",
    output:[{type:"message",role:"assistant",status:"completed",content:[{type:"output_text",text:"test result"}]}],
    usage:{input_tokens:8,output_tokens:4,total_tokens:12}}),{headers:{"x-request-id":"req_fixture"}});
}
export async function enqueue(host) {
  const task = {schema_version:"kratt-prime/v0.1",task_id:randomUUID(),actor:"operator",action:"openai.responses.generate",
    target:{resource_type:"ai-model",resource_id:input.model},constraints:{provider:"openai",model:input.model,
      maxOutputTokens:input.maxOutputTokens,inputDigest:requestDigest},required_evidence:[],created_at:new Date().toISOString(),
    requested_authority:["ai.inference"],status:"PENDING"};
  const principal = {id:task.actor};
  const key = "kratt:"+task.task_id+":"+canonicalTaskDigest(task).slice(7);
  const result = await host.store.reserveAuthorizedIntent({task,principal,idempotencyKey:key,providerPayload:{task,principal}});
  if (!result.ok) throw new Error(result.reason);
  return result.outbox_id;
}
export async function claim(host, outboxId, workerId = "worker-one") {
  const row = await host.store.claimOutboxById({outboxId,workerId});
  return {payload:row.payload,idempotencyKey:row.idempotency_key,execution:{outboxId,workerId,leaseToken:row.lease_token,
    provider:"openai",idempotencyKey:row.idempotency_key,correlationId:row.correlation_id}};
}
