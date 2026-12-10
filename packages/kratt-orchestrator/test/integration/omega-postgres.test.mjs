import {createGovernedPhase2Gateway,PHASE2_GATEWAY_SCHEMA} from "../../src/host/governed-provider-gateway.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { readFile } from "node:fs/promises";
import { poolFor } from "./inference-fixture.mjs";
import { createPostgresOmegaJournal } from "../../../kratt-core/src/postgres-omega-journal.mjs";
import { createJackbotEventStore } from "../../src/jackbot-event-store.mjs";
import { RATE_CAPABILITY } from "../../src/omega/contract-rate.mjs";
import { canonicalOmegaAuthorityPayload, createOmegaAuthority } from "../../src/omega/phase2-authority.mjs";
import { createOmegaPhase2PostgresRuntime } from "../../src/omega/phase2-postgres.mjs";
import { createOmegaPhase3PostgresRuntime, createOmegaAttestationVerifier } from "../../src/omega/phase3-attestation.mjs";
import { createOmegaPhase2Runtime, prepareOmegaPhase2Task } from "../../src/omega/phase2-runtime.mjs";

const MIGRATION = await readFile(new URL("../../../kratt-core/migrations/0005_omega_postgres_journal.sql",
  import.meta.url), "utf8");
const DISABLED = process.env.KRATT_INFERENCE_TEST_DATABASE_URL
  ? false : "disposable loopback PostgreSQL not configured";
const NOW = Date.parse("2026-12-09T12:00:00.000Z");
const ACCOUNT = "omega-integration";
const AUDIENCE = "omega-local:" + ACCOUNT;
const ISSUER = "omega-ci";
const KEY = "fixture";
const PRINCIPAL = "ci-principal";
const POLICY = "p1";
const SOURCE = "55154d89956705c7de7cdf0b288340d127278ba2";
const LIFECYCLE = ["omega2-account-v1","omega2-reserved-v1","omega2-claimed-v1","omega2-settled-v1","jackbot-event-v1"];
const bindingKeys = ["taskId","requestDigest","inputDigest","principalId","capabilityId","policyVersion"];
const clock = () => NOW;

async function fixture(t) {
  const schema = "test_" + randomUUID().replaceAll("-","");
  const pool = poolFor(schema);
  const other = poolFor(schema);
  t.after(async () => {
    try {
      await other.end();
      await pool.query("DROP SCHEMA IF EXISTS " + schema + " CASCADE");
    } finally { await pool.end(); }
  });
  await pool.query("CREATE SCHEMA " + schema);
  await pool.query(MIGRATION);
  await pool.query("INSERT INTO omega_journal_heads(journal_id) VALUES($1)", [ACCOUNT]);
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const authority = createOmegaAuthority({
    audience:AUDIENCE, policyVersion:POLICY, now:clock,
    trustedKeys:[{issuer:ISSUER,keyId:KEY,publicKey,principals:[PRINCIPAL],capabilities:[RATE_CAPABILITY]}]
  });
  function signedTask(taskId = "rate") {
    const task = {schemaVersion:2,taskId,correlationId:taskId,causationId:null,capabilityId:RATE_CAPABILITY,
      input:{quantity:84,duration:2},principalId:PRINCIPAL,policyVersion:POLICY,resourceLimits:{computeUnits:1},
      deadline:NOW+60_000,idempotencyKey:taskId};
    const bound = prepareOmegaPhase2Task(task);
    const unsigned = {schema:"3xt-omega-authority/v1",issuer:ISSUER,keyId:KEY,audience:AUDIENCE,
      ...Object.fromEntries(bindingKeys.map(k=>[k,bound[k]])),
      nonce:"omega-integration-" + taskId,issuedAt:new Date(NOW-1_000).toISOString(),
      expiresAt:new Date(NOW+30_000).toISOString()};
    const grant = {...unsigned,signature:sign(null,canonicalOmegaAuthorityPayload(unsigned),privateKey).toString("base64url")};
    return [task,grant];
  }
  const store = (connection = pool, journalId = ACCOUNT) => createPostgresOmegaJournal({pool:connection,journalId});
  const runtime = (journal = store()) => createOmegaPhase2Runtime({store:journal,authority,accountId:ACCOUNT,
    capacityUnits:1,sourceCommit:SOURCE,now:clock,enabled:true});
  const composed = pool => createOmegaPhase2PostgresRuntime({pool,authority,accountId:ACCOUNT,
    capacityUnits:1,sourceCommit:SOURCE,now:clock,enabled:true});
  return {pool,other,store,runtime,signedTask,composed,authority};
}

test("PostgreSQL persists signed OMEGA result, spend and JACKBOT event across new owners", {skip:DISABLED}, async t => {
  const {pool, other, store, runtime, signedTask, composed} = await fixture(t);
  // The SQL migration itself must be safe to apply again without resetting records.
  const request = signedTask();
  const first = await composed(pool).process(...request);
  assert.equal(first.status,"COMPLETED",JSON.stringify(first));
  assert.deepEqual(first.receipt.result,{rate:42});
  await pool.query(MIGRATION);
  const before = await store(other).readAll();
  assert.deepEqual(before.map(row=>row.key),LIFECYCLE);
  const replay = await composed(other).process(...request);
  assert.equal(replay.status,"REPLAYED",JSON.stringify(replay));
  assert.deepEqual(replay.receipt,first.receipt);
  assert.deepEqual(await store().readAll(),before);
  const status = await runtime(store(other)).status();
  assert.equal(status.status,"OK");
  assert.equal(status.committedUnits,1);
  assert.equal(status.reservedUnits,0);
  assert.equal(status.availableUnits,0);
  const bus = createJackbotEventStore({store:store(other)});
  assert.equal((await bus.list({limit:10})).total,1);
});

test("competing PostgreSQL owners cannot produce a second reservation or replace a reviewed head", {skip:DISABLED}, async t => {
  const {other,store,runtime,signedTask} = await fixture(t);
  const first = store(), second = store(other);
  await Promise.all([first.open(),second.open()]);
  const results = await Promise.all([
    runtime(first).process(...signedTask("left")),
    runtime(second).process(...signedTask("right"))
  ]);
  assert.deepEqual(results.map(r=>r.status).sort(),["BLOCKED","COMPLETED"]);
  assert.equal(results.find(r=>r.status==="BLOCKED").receipt,undefined);
  assert.deepEqual((await store(other).readAll()).map(r=>r.key),LIFECYCLE);
  const loser = results[0].status==="BLOCKED" ? "left":"right";
  const after = await runtime(store(other)).process(...signedTask(loser));
  assert.equal(after.status,"DENIED");
  assert.equal(after.reason,"INSUFFICIENT_RESOURCES");
});

test("losing a real PostgreSQL COMMIT acknowledgement cannot double-settle", {skip:DISABLED}, async t => {
  const {pool,other,store,runtime,signedTask} = await fixture(t);
  let lost = false;
  const faultPool = {
    query: (...args)=>pool.query(...args),
    async connect() {
      const connection=await pool.connect();
      let settlement=false;
      return {
        release: (...args)=>connection.release(...args),
        async query(sql,bindings) {
          const command=typeof sql==="string" ? sql : sql.text;
          if ((bindings??sql.values??[]).includes("omega2-settled-v1")) settlement=true;
          const result=await connection.query(sql,bindings);
          if (settlement && !lost && /^COMMIT\b/i.test(command.trim())) {
            lost=true;
            throw new Error("simulated acknowledgement loss after actual PostgreSQL COMMIT");
          }
          return result;
        }
      };
    }
  };
  const request=signedTask();
  const uncertain=await runtime(store(faultPool)).process(...request);
  assert.equal(lost,true);
  assert.equal(uncertain.status,"BLOCKED",JSON.stringify(uncertain));
  assert.equal(uncertain.receipt,undefined);
  assert.deepEqual((await store(other).readAll()).map(r=>r.key),LIFECYCLE.slice(0,4));
  const recovery=await runtime(store(other)).process(...request);
  assert.equal(recovery.status,"REPLAYED",JSON.stringify(recovery));
  assert.deepEqual(recovery.receipt.result,{rate:42});
  assert.deepEqual((await store().readAll()).map(r=>r.key),LIFECYCLE);
});

test("unprovisioned PostgreSQL journal does not create a resource account", {skip:DISABLED}, async t => {
  const {pool,store,runtime,signedTask} = await fixture(t);
  const result = await runtime(store(pool,"not-provisioned")).process(...signedTask());
  assert.equal(result.status,"BLOCKED");
  assert.equal(result.receipt,undefined);
  assert.equal(Number((await pool.query("SELECT count(*) FROM omega_journal_heads")).rows[0].count),1);
  assert.equal(Number((await pool.query("SELECT count(*) FROM omega_journal_entries")).rows[0].count),0);
});

test("a restarted PostgreSQL owner holds a durable claim with no proven result", {skip:DISABLED}, async t => {
  const {other, store, runtime, signedTask} = await fixture(t);
  const durable = store();
  const interrupted = {
    open:()=>durable.open(),
    readAll:()=>durable.readAll(),
    async put(row) {
      const acknowledgement = await durable.put(row);
      if (row.key==="omega2-claimed-v1") throw new Error("interrupted after durable claim");
      return acknowledgement;
    }
  };
  const request=signedTask();
  assert.equal((await runtime(interrupted).process(...request)).status,"BLOCKED");
  assert.equal((await runtime(store(other)).process(...request)).status,"RECOVERY_REQUIRED");
  const status=await runtime(store(other)).status();
  assert.equal(status.status,"OK");
  assert.equal(status.reservedUnits,1);
  assert.equal(status.committedUnits,0);
  assert.equal(status.availableUnits,0);
  assert.deepEqual((await store().readAll()).map(r=>r.key),LIFECYCLE.slice(0,3));
});

test("a corrupted PostgreSQL entry with an unchanged head is rejected on reopen", {skip:DISABLED}, async t => {
  const {pool,other,composed,signedTask}=await fixture(t);
  const request=signedTask();
  assert.equal((await composed(pool).process(...request)).status,"COMPLETED");
  const changed=await pool.query(
    "UPDATE omega_journal_entries SET value=jsonb_build_object('changed', true) WHERE journal_id=$1 AND sequence=2",
    [ACCOUNT]);
  assert.equal(changed.rowCount,1);
  const result=await composed(other).process(...request);
  assert.equal(result.status,"BLOCKED");
  assert.equal(result.receipt,undefined);
  assert.equal(Number((await pool.query(
    "SELECT count(*) FROM omega_journal_entries WHERE journal_id=$1",[ACCOUNT])).rows[0].count),5);
});

test("Phase III signs verified PostgreSQL settlement after restart without extra writes", {skip:DISABLED}, async t=>{
  const {pool,other,store,signedTask,composed,authority}=await fixture(t);
  const request=signedTask();
  const completed=await composed(pool).process(...request);
  assert.equal(completed.status,"COMPLETED");
  const before=await store().readAll();
  const evidenceKeys=generateKeyPairSync("ed25519");
  const identity={issuer:"sandbox-evidence",keyId:"evidence-1",audience:"offline-review",accountId:ACCOUNT};
  const restarted=createOmegaPhase3PostgresRuntime({pool:other,authority,accountId:ACCOUNT,
    capacityUnits:1,sourceCommit:SOURCE,now:clock,enabled:true,
    attestation:{...identity,privateKey:evidenceKeys.privateKey}});
  const signed=await restarted.attest(...request);
  assert.equal(signed.status,"SIGNED_LOCAL_ATTESTATION",JSON.stringify(signed));
  assert.deepEqual(signed.bundle.receipt.result,{rate:42});
  const prepared=prepareOmegaPhase2Task(request[0]);
  const verifier=createOmegaAttestationVerifier({...identity,publicKey:evidenceKeys.publicKey});
  assert.equal(verifier.verify(signed.bundle,{taskId:prepared.taskId,requestDigest:prepared.requestDigest,
    sourceCommit:SOURCE}).status,"VERIFIED_LOCAL_ATTESTATION");
  assert.deepEqual(await store().readAll(),before);
});

test("Phase II gateway uses PostgreSQL journal, restores evidence and does not resettle", {skip:DISABLED}, async t=>{
  const {pool,other,store,signedTask,authority}=await fixture(t);
  const [task,credential]=signedTask();
  const request={schema:PHASE2_GATEWAY_SCHEMA,providerId:"genesis-local",task,credential};
  const build=connection=>createGovernedPhase2Gateway({pool:connection,principalRef:PRINCIPAL,
    authority,accountId:ACCOUNT,capacityUnits:1,sourceCommit:SOURCE,now:clock,enabled:true});
  const first=await build(pool).submit(request);
  assert.equal(first.status,"COMPLETED",JSON.stringify(first));
  const reopened=build(other);
  assert.equal((await reopened.status(request)).status,"SETTLED");
  assert.deepEqual((await reopened.receipt(request)).continuum,first.continuum);
  assert.equal((await reopened.submit(request)).status,"REPLAYED");
  assert.deepEqual((await store().readAll()).map(row=>row.key),LIFECYCLE);
});
