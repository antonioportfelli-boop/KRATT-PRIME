import test from "node:test";
import assert from "node:assert/strict";
import {generateKeyPairSync,randomUUID,sign} from "node:crypto";
import {readFile} from "node:fs/promises";
import {Pool} from "pg";
import {execFile} from "node:child_process";
import {promisify} from "node:util";

const exec = promisify(execFile);
import {poolFor} from "./inference-fixture.mjs";
import {createPostgresOmegaJournal} from "../../../kratt-core/src/postgres-omega-journal.mjs";
import {createPostgresOmegaDelivery} from "../../../kratt-core/src/postgres-omega-delivery.mjs";
import {canonicalOmegaAuthorityPayload,createOmegaAuthority} from "../../src/omega/phase2-authority.mjs";
import {createOmegaPhase2PostgresRuntime} from "../../src/omega/phase2-postgres.mjs";
import {prepareOmegaPhase2Task} from "../../src/omega/phase2-runtime.mjs";
import {RATE_CAPABILITY} from "../../src/omega/contract-rate.mjs";

const skip=process.env.KRATT_INFERENCE_TEST_DATABASE_URL?false:"disposable loopback PostgreSQL not configured";
const migrations=await Promise.all(["0005_omega_postgres_journal","0006_omega_execution_lease",
  "0007_omega_role_isolation","0008_omega_delivery"].map(name=>
  readFile(new URL(`../../../kratt-core/migrations/${name}.sql`,import.meta.url),"utf8")));
const journalId="delivery-account";
const otherJournal="other-tenant";
const NOW=Date.parse("2026-12-09T12:00:00.000Z");
const sourceCommit="3ee939d02b5f588d06d07ea4590699f286a50da8";
const fields=["taskId","requestDigest","inputDigest","principalId","capabilityId","policyVersion"];

async function fixture(t) {
  const suffix=randomUUID().replaceAll("-","");
  const schema="test_"+suffix;
  const login="deliver_"+suffix;
  const owner=poolFor(schema);
  const pools=[];
  t.after(async()=>{
    try {
      await Promise.all(pools.map(pool=>pool.end()));
      await owner.query("DROP SCHEMA IF EXISTS "+schema+" CASCADE");
      await owner.query("DROP ROLE IF EXISTS "+login);
    } finally {await owner.end();}
  });
  await owner.query("CREATE SCHEMA "+schema);
  for (const migration of migrations) await owner.query(migration);
  await owner.query("INSERT INTO omega_journal_heads(journal_id,lease_required) VALUES($1,true),($2,true)",
    [journalId,otherJournal]);
  const tmpPassword=randomUUID();
  await owner.query(`CREATE ROLE ${login} LOGIN NOINHERIT PASSWORD '${tmpPassword}'`);
  // The real runtime account below is fenced, but its fixture writes use the
  // migration-owner connection and a real lease. The delivery login is distinct.
  await owner.query("SELECT omega_bind_login($1::regrole,$2,'delivery')",[login,journalId]);
  const workerPool=()=>{
    const url=new URL(process.env.KRATT_INFERENCE_TEST_DATABASE_URL);
    url.username=login; url.password=tmpPassword;
    const pool=new Pool({connectionString:url.href,options:"-c search_path="+schema});
    pools.push(pool);
    return pool;
  };
  const {createPostgresOmegaLeaseManager}=await import("../../../kratt-core/src/postgres-omega-lease.mjs");
  const lease=(await createPostgresOmegaLeaseManager({pool:owner,journalId}).acquire({ownerId:"test",ttlMs:60000})).lease;
  const {privateKey,publicKey}=generateKeyPairSync("ed25519");
  const audience="omega-local:"+journalId;
  const authority=createOmegaAuthority({audience,policyVersion:"p1",now:()=>NOW,
    trustedKeys:[{issuer:"ci-local",keyId:"ephemeral",publicKey,principals:["test"],capabilities:[RATE_CAPABILITY]}]});
  const input=(taskId)=>{
    const task={schemaVersion:2,taskId,correlationId:taskId,causationId:null,capabilityId:RATE_CAPABILITY,
      input:{quantity:84,duration:2},principalId:"test",policyVersion:"p1",resourceLimits:{computeUnits:1},
      deadline:NOW+60000,idempotencyKey:taskId};
    const binding=prepareOmegaPhase2Task(task);
    const unsigned={schema:"3xt-omega-authority/v1",issuer:"ci-local",keyId:"ephemeral",audience,
      ...Object.fromEntries(fields.map(key=>[key,binding[key]])),nonce:"nonce-delivery-"+taskId,
      issuedAt:new Date(NOW-1000).toISOString(),expiresAt:new Date(NOW+30000).toISOString()};
    return [task,{...unsigned,signature:sign(null,canonicalOmegaAuthorityPayload(unsigned),privateKey).toString("base64url")}];
  };
  const execute=(taskId,pool=owner)=>createOmegaPhase2PostgresRuntime({pool,lease,authority,accountId:journalId,
    capacityUnits:5,sourceCommit,now:()=>NOW,enabled:true}).process(...input(taskId));
  const delivery=(pool=workerPool(),target=journalId)=>createPostgresOmegaDelivery({pool,journalId:target,enabled:true});
  return {owner,workerPool,execute,delivery,lease};
}

test("dispatch is opt-in and validates host input before SQL",async()=>{
  let callCount=0;
  const pool={query(){callCount++;}};
  await assert.rejects(createPostgresOmegaDelivery({pool,journalId}).claim(),/OMEGA_DELIVERY_DISABLED/);
  const d=createPostgresOmegaDelivery({pool,journalId,enabled:true});
  await assert.rejects(d.claim({leaseMs:99}),/OMEGA_DELIVERY_LEASE/);
  await assert.rejects(d.consume("bad"),/OMEGA_DELIVERY_TOKEN/);
  await assert.rejects(d.inspect({limit:101}),/OMEGA_DELIVERY_PAGE/);
  assert.equal(callCount,0);
});

test("signed settlement inserts one intent; a new worker process recovers a lost inbox acknowledgement",
  {skip,timeout:20000},async t=>{
    const {owner,execute,delivery,workerPool,lease}=await fixture(t);
    const work=await execute("first");
    assert.equal(work.status,"COMPLETED",JSON.stringify(work));
    assert.equal(work.receipt.result.rate,42);
    const d=delivery();
    const pending=await d.inspect({limit:1});
    assert.equal(pending.length,1);
    assert.equal(pending[0].receiptDigest,work.receipt.receiptDigest);
    assert.equal(pending[0].evidenceDigest,work.evidence.contentDigest);
    assert.equal(pending[0].state,"PENDING");
    assert.deepEqual(await d.inspect({afterSequence:pending[0].sequence}),[]);
    const worker1=workerPool();
    const dropped={async query(query) {
      const result=await worker1.query(query);
      if (query.text.includes("omega_delivery_consume")) throw Error("local test drops response after persisted inbox");
      return result;
    }};
    const first=await delivery(dropped).claim({leaseMs:500});
    assert.equal(await d.acknowledge(first.token),"INBOX_NOT_CONFIRMED");
    await assert.rejects(delivery(dropped).consume(first.token),/OMEGA_DELIVERY_OPERATION_UNCERTAIN/);
    assert.equal((await d.inspect())[0].locallyConsumed,true);
    await owner.query("SELECT pg_sleep(0.55)");
    const workerOptions=workerPool().options;
    const deliveryModule=new URL("../../../kratt-core/src/postgres-omega-delivery.mjs",import.meta.url).href;
    const childSource=`
      import {Pool} from "pg";
      import {createPostgresOmegaDelivery} from ${JSON.stringify(deliveryModule)};
      const pool = new Pool({connectionString:process.env.LOCAL_TEST_DSN,options:process.env.LOCAL_TEST_OPTIONS});
      try {
        const worker=createPostgresOmegaDelivery({pool,journalId:process.env.LOCAL_TEST_JOURNAL,enabled:true});
        const claim=await worker.claim({leaseMs:10000});
        const outcome=[claim,await worker.consume(claim.token),await worker.acknowledge(claim.token)];
        console.log(JSON.stringify(outcome));
      } finally { await pool.end(); }
    `;
    const {stdout}=await exec(process.execPath,["--input-type=module","-e",childSource],{
      timeout:5000,env:{LOCAL_TEST_DSN:workerOptions.connectionString,LOCAL_TEST_OPTIONS:workerOptions.options,
        LOCAL_TEST_JOURNAL:journalId},
    });
    const [second,consumed,acked]=JSON.parse(stdout);
    assert.equal(second.eventId,first.eventId);
    assert.equal(second.attempt,2);
    assert.equal(await d.acknowledge(first.token),"STALE_CLAIM");
    assert.equal(consumed,"DUPLICATE");
    assert.equal(acked,"ACKED");
    assert.equal(await delivery().acknowledge(second.token),"ACKED");
    assert.equal(await d.claim(),null);
    const replay=await execute("first");
    assert.equal(replay.status,"REPLAYED");
    assert.deepEqual(replay.receipt,work.receipt);
    const rows=await createPostgresOmegaJournal({pool:owner,journalId,lease}).readAll();
    assert.equal(rows.filter(row=>row.key==="omega2-settled-v1").length,1);
    assert.deepEqual((await d.inspect()).map(row=>[row.state,row.attempts]),[["ACKED",2]]);
    await assert.rejects(delivery(workerPool(),otherJournal).claim(),/OMEGA_DELIVERY_DENIED/);
  });

test("competing local workers never share a claim; retries back off and stop at five",
  {skip,timeout:20000},async t=>{
    const {owner,execute,delivery}=await fixture(t);
    assert.equal((await execute("retry")).status,"COMPLETED");
    const p=delivery(),q=delivery();
    const outcomes=await Promise.all([p.claim({leaseMs:5000}),q.claim({leaseMs:5000})]);
    const claims=outcomes.filter(Boolean);
    assert.equal(claims.length,1);
    let claim=claims[0];
    for (let i=1;i<=5;i++) {
      assert.equal(claim.attempt,i);
      assert.equal(await p.retry(claim.token),i===5?"DEAD":"PENDING");
      if (i<5) {
        assert.equal(await q.claim(),null);
        await owner.query("SELECT pg_sleep($1)",[(100 * 2**(i-1)+50)/1000]);
        claim=await q.claim({leaseMs:5000});
      }
    }
    assert.equal(await p.claim(),null);
    assert.deepEqual((await q.inspect()).map(row=>[row.state,row.attempts,row.locallyConsumed]),[["DEAD",5,false]]);
  });

test("settlement and delivery intent both roll back if the journal transaction cannot commit",
  {skip,timeout:20000},async t=>{
    const {owner,execute,delivery}=await fixture(t);
    const broken={query:(...args)=>owner.query(...args),async connect() {
      const client=await owner.connect();
      let settlement=false;
      return {release: (...args)=>client.release(...args), async query(statement,bindings) {
        if (bindings?.includes("omega2-settled-v1")) settlement=true;
        if (settlement && statement==="COMMIT") {
          await client.query("ROLLBACK");
          throw Error("local test simulates database abort after intent");
        }
        return client.query(statement,bindings);
      }};
    }};
    const result=await execute("abort",broken);
    assert.notEqual(result.status,"COMPLETED");
    assert.deepEqual(await delivery().inspect(),[]);
    assert.equal((await owner.query("SELECT count(*)::integer AS n FROM omega_journal_entries WHERE kind='omega2-settled-v1'")).rows[0].n,0);
  });
