import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { generateKeyPairSync, randomBytes, randomUUID, sign } from "node:crypto";
import { readFile } from "node:fs/promises";
import { cpus, arch, platform, release } from "node:os";
import { performance } from "node:perf_hooks";
import { Pool } from "pg";
import { createPostgresOmegaDelivery } from "../../../kratt-core/src/postgres-omega-delivery.mjs";
import { poolFor } from "./inference-fixture.mjs";
import { createPostgresOmegaLeaseManager } from "../../../kratt-core/src/postgres-omega-lease.mjs";
import { createGovernedPhase2Gateway, PHASE2_GATEWAY_SCHEMA } from "../../src/host/governed-provider-gateway.mjs";
import { createOmegaAttestationVerifier } from "../../src/omega/phase3-attestation.mjs";
import { canonicalOmegaAuthorityPayload, createOmegaAuthority } from "../../src/omega/phase2-authority.mjs";
import { prepareOmegaPhase2Task } from "../../src/omega/phase2-runtime.mjs";
import { RATE_CAPABILITY } from "../../src/omega/contract-rate.mjs";

const warmup = 4;
const db = process.env.KRATT_INFERENCE_TEST_DATABASE_URL;
const timing = async (fn, into) => {
  const start = performance.now();
  const result = await fn();
  into.push(performance.now() - start);
  return result;
};
const summary = metrics => {
  const sorted = metrics.slice(warmup).sort((a, b) => a - b);
  const quantile = p => Number(sorted[Math.ceil(sorted.length * p) - 1].toFixed(3));
  return {samples: sorted.length,p50Ms:quantile(.50),p95Ms:quantile(.95),p99Ms:quantile(.99)};
};

test("benchmark: signed compute, evidence and cold-worker replay over loopback PostgreSQL", {
  skip: !db && "disposable loopback PostgreSQL not configured", timeout: 120000,
}, async t => {
  const requested = process.env.OMEGA_BENCH_SAMPLES ?? "32";
  assert.match(requested,/^(?:[1-9]|[1-5][0-9]|60)$/);
  const samples = Number(requested);
  const sourceCommit = execFileSync("git", ["rev-parse","HEAD"], {encoding:"utf8"}).trim();
  assert.match(sourceCommit,/^[0-9a-f]{40}$/);
  const schema = "test_" + randomUUID().replaceAll("-","");
  const accountId = "omega-benchmark", principalRef = "fixture-caller", policyVersion = "bench-fixture-policy";
  const audience = "omega-local:" + accountId;
  const setup = poolFor(schema);
  const rolePools = [];
  const roleNames = [];
  let pool, manager, lease, gateway, server;
  t.after(async () => {
    if (server) await new Promise(resolve => server.close(resolve));
    try {
      if (pool) await pool.end();
      await Promise.all(rolePools.map(p=>p.end()));
      for (const role of roleNames) await setup.query("DROP OWNED BY " + role);
      await setup.query("DROP SCHEMA IF EXISTS "+schema+" CASCADE");
      for (const role of roleNames) await setup.query("DROP ROLE " + role);
    } finally {await setup.end();}
  });
  await setup.query("CREATE SCHEMA " + schema);
  for (const name of ["0005_omega_postgres_journal.sql","0006_omega_execution_lease.sql",
    "0007_omega_role_isolation.sql","0008_omega_delivery.sql"]) {
    await setup.query(await readFile(new URL(`../../../kratt-core/migrations/${name}`,import.meta.url),"utf8"));
  }
  await setup.query("INSERT INTO omega_journal_heads(journal_id,lease_required) VALUES($1,true)",[accountId]);
  async function restrictedLogin(kind) {
    const role = "bench_" + kind + "_" + randomUUID().replaceAll("-","");
    const password = randomBytes(24).toString("hex");
    await setup.query("CREATE ROLE " + role + " LOGIN NOINHERIT PASSWORD '" + password + "'");
    roleNames.push(role);
    await setup.query("SELECT omega_bind_login($1::regrole,$2,$3)",[role,accountId,kind]);
    const url = new URL(db);
    url.username = role;
    url.password = password;
    return () => new Pool({connectionString:url.href,options:"-c search_path="+schema,max:2});
  }
  const newWriterPool = await restrictedLogin("writer");
  const operatorPool = (await restrictedLogin("lease"))();
  const deliveryPool = (await restrictedLogin("delivery"))();
  rolePools.push(operatorPool, deliveryPool);
  const deliveries = createPostgresOmegaDelivery({pool:deliveryPool,journalId:accountId,enabled:true});
  const {rows:[version]} = await setup.query("SHOW server_version");
  const authorityKeys = generateKeyPairSync("ed25519"), evidenceKeys = generateKeyPairSync("ed25519");
  const authority = createOmegaAuthority({audience, policyVersion, trustedKeys:[{
    issuer:"bench-fixture",keyId:"fixture-authority-key",publicKey:authorityKeys.publicKey,
    principals:[principalRef],capabilities:[RATE_CAPABILITY],
  }]});
  const signer = {issuer:"bench-evidence",keyId:"fixture-evidence-key",audience:"independent-local-reader",accountId};
  const verifier = createOmegaAttestationVerifier({...signer,publicKey:evidenceKeys.publicKey});
  let worker = 0;
  async function openWorker() {
    pool = newWriterPool();
    manager = createPostgresOmegaLeaseManager({pool:operatorPool,journalId:accountId});
    const acquired = await manager.acquire({ownerId:"bench-worker-"+ ++worker,ttlMs:60000});
    assert.equal(acquired.status,"ACQUIRED");
    lease = acquired.lease;
    gateway = createGovernedPhase2Gateway({pool,lease,principalRef,authority,accountId,
      capacityUnits:samples+warmup,sourceCommit,enabled:true,attestation:{...signer,privateKey:evidenceKeys.privateKey}});
  }
  await openWorker();

  // Private fixture HTTP server only: never exposed on non-loopback or reused as a production gateway.
  server = createServer(async (req,res) => {
    try {
      const action = req.url === "/submit" ? "submit" : req.url === "/attest" ? "attest" : null;
      if (req.method !== "POST" || !action) {res.writeHead(404).end();return;}
      const chunks = [];
      let bytes = 0;
      for await (const chunk of req) {
        bytes += chunk.length;
        if (bytes > 8192) {res.writeHead(413).end();return;}
        chunks.push(chunk);
      }
      const output = await gateway[action](JSON.parse(Buffer.concat(chunks).toString("utf8")));
      res.writeHead(200,{"content-type":"application/json"}).end(JSON.stringify(output));
    } catch {res.writeHead(400).end();}
  });
  server.requestTimeout = 5000;
  await new Promise((resolve,reject) => {
    server.once("error",reject);
    server.listen(0,"127.0.0.1",resolve);
  });
  async function call(path,request) {
    const result = await fetch("http://127.0.0.1:"+server.address().port+path,{
      method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(request),
      signal:AbortSignal.timeout(10000),
    });
    assert.equal(result.status,200);
    return result.json();
  }
  function signed(i) {
    const now = Date.now(), taskId = "bench-task-"+i;
    const task = {schemaVersion:2,taskId,correlationId:taskId,causationId:null,
      capabilityId:RATE_CAPABILITY,input:{quantity:84,duration:2},principalId:principalRef,policyVersion,
      resourceLimits:{computeUnits:1},deadline:now+120000,idempotencyKey:taskId};
    const {inputDigest,requestDigest} = prepareOmegaPhase2Task(task);
    const payload = {schema:"3xt-omega-authority/v1",issuer:"bench-fixture",keyId:"fixture-authority-key",
      audience,taskId,requestDigest,inputDigest,principalId:principalRef,capabilityId:task.capabilityId,
      policyVersion,nonce:"bench-fixture-nonce-"+taskId,issuedAt:new Date(now-1000).toISOString(),
      expiresAt:new Date(now+90000).toISOString()};
    return {schema:PHASE2_GATEWAY_SCHEMA,providerId:"genesis-local",task,credential:{...payload,
      signature:sign(null,canonicalOmegaAuthorityPayload(payload),authorityKeys.privateKey).toString("base64url")}};
  }
  const measurements = {submitAndSettle:[],missingAuthorityDenied:[],evidenceAttest:[],independentVerify:[],workerReopenAndReplay:[],localDeliveryAndAcknowledgement:[]};
  let journalRows = 0;
  for (let i = 0; i < samples + warmup; i++) {
    const request = signed(i);
    const {credential, ...unsignedRequest} = request;
    assert.equal((await timing(()=>call("/submit", {...unsignedRequest,credential:null}), measurements.missingAuthorityDenied)).status,"DENIED");
    const completed = await timing(()=>call("/submit",request),measurements.submitAndSettle);
    assert.equal(completed.status,"COMPLETED",JSON.stringify(completed));
    assert.deepEqual(completed.receipt.result,{rate:42});
    const attested = await timing(()=>call("/attest",request),measurements.evidenceAttest);
    assert.equal(attested.status,"SIGNED_LOCAL_ATTESTATION");
    const expected = {taskId:completed.receipt.taskId,requestDigest:completed.receipt.requestDigest,sourceCommit};
    const verified = await timing(()=>verifier.verify(attested.bundle,expected),measurements.independentVerify);
    assert.equal(verified.status,"VERIFIED_LOCAL_ATTESTATION");
    assert.equal(verified.externalAuthorityVerified,false);
    const before = (await setup.query("SELECT sequence,hash FROM omega_journal_heads WHERE journal_id=$1",[accountId])).rows[0];
    const replayed = await timing(async () => {
      assert.equal((await manager.release(lease)).status,"RELEASED");
      await pool.end();
      pool = undefined;
      await openWorker();
      return call("/submit",request);
    },measurements.workerReopenAndReplay);
    assert.equal(replayed.status,"REPLAYED");
    assert.deepEqual(replayed.receipt,completed.receipt);
    const after = (await setup.query("SELECT sequence,hash FROM omega_journal_heads WHERE journal_id=$1",[accountId])).rows[0];
    assert.deepEqual(after,before);
    journalRows = after.sequence;
    await timing(async () => {
      const claim = await deliveries.claim({leaseMs:10000});
      assert.ok(claim);
      assert.equal(await deliveries.consume(claim.token),"CONSUMED");
      assert.equal(await deliveries.consume(claim.token),"DUPLICATE");
      assert.equal(await deliveries.acknowledge(claim.token),"ACKED");
      const [event] = await deliveries.inspect({limit:1,afterSequence:claim.sequence - 1});
      assert.equal(event.eventId,claim.eventId);
      assert.equal(event.receiptDigest,completed.receipt.receiptDigest);
      assert.equal(event.state,"ACKED");
    },measurements.localDeliveryAndAcknowledgement);
  }
  console.log("OMEGA_SYSTEM_BENCHMARK "+JSON.stringify({
    sourceCommit,node:process.version,os:platform(),arch:arch(),kernel:release(),cpu:cpus()[0]?.model,
    postgres:version.server_version,transport:"HTTP/1.1 IPv4 loopback plus independent pg TCP pools",
    work:"signed genesis-local rate 84 / 2 using one compute unit",workers:1,warmup,samples,journalRows,
    measurements:Object.fromEntries(Object.entries(measurements).map(([name,values])=>[name,summary(values)])),
    excluded:["database restart","process restart (cold worker instance and pool only)","remote services","external evidence authority"],
    phaseIIIBaseline:{path:"engineering/omega/phase-iii/BENCHMARK_RESULTS.json",comparable:false},
  }));
});
