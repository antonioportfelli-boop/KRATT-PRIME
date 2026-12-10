import {createGovernedPhase2Gateway,PHASE2_GATEWAY_SCHEMA} from "../src/host/governed-provider-gateway.mjs";
import {projectOmegaExecutionEvidence} from "../src/continuum/execution-receipt.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import {generateKeyPairSync, sign} from "node:crypto";
import {mkdtemp, readFile, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {PrimeStore} from "../../kratt-core/src/prime-store.mjs";
import {createJackbotEventStore} from "../src/jackbot-event-store.mjs";
import {RATE_CAPABILITY} from "../src/omega/contract-rate.mjs";
import {PHASE2_DAG_CAPABILITY, STATISTICS_CAPABILITY, MATRIX_CAPABILITY} from "../src/omega/phase2-capabilities.mjs";
import {canonicalOmegaAuthorityPayload, createOmegaAuthority} from "../src/omega/phase2-authority.mjs";
import {createOmegaPhase2Runtime, prepareOmegaPhase2Task} from "../src/omega/phase2-runtime.mjs";

const exec = promisify(execFile);
const ACCOUNT = "phase2-test";
const SOURCE = "c7936694dbba20c7e7c5122c1cafcf7b241340cd";
const NOW = Date.parse("2026-12-09T12:00:00.000Z");
const ACCOUNT_KEY = "omega2-account-v1";
const RESERVE_KEY = "omega2-reserved-v1";
const CLAIM_KEY = "omega2-claimed-v1";
const SETTLE_KEY = "omega2-settled-v1";
const EVENT_KEY = "jackbot-event-v1";
const bindingKeys = ["taskId","requestDigest","inputDigest","principalId","capabilityId","policyVersion"];
const wire = (taskId = "one", changes = {}) => ({
  schemaVersion:2, taskId, correlationId:"correlation", causationId:null,
  capabilityId:RATE_CAPABILITY, input:{quantity:84,duration:2}, principalId:"test-principal",
  policyVersion:"local-policy-v1", resourceLimits:{computeUnits:1}, deadline:NOW+120_000,
  idempotencyKey:`idem-${taskId}`, ...changes
});
const dagRequest = () => wire("three-capabilities",{
  capabilityId:PHASE2_DAG_CAPABILITY,
  resourceLimits:{computeUnits:7},
  input:{output:"ratio",nodes:[
    {id:"mean",capabilityId:STATISTICS_CAPABILITY,args:{values:{value:[80,88]}}},
    {id:"dot",capabilityId:MATRIX_CAPABILITY,args:{left:{value:[2,0]},right:{value:[1,17]}}},
    {id:"ratio",capabilityId:RATE_CAPABILITY,args:{quantity:{node:"mean",field:"mean"},duration:{node:"dot",field:"dot"}}}
  ]}
});


async function setup(t) {
  const directory = await mkdtemp(join(tmpdir(),"omega-governed-"));
  t.after(() => rm(directory,{recursive:true,force:true}));
  const path = join(directory,"prime.jsonl");
  const {privateKey,publicKey} = generateKeyPairSync("ed25519");
  const authorityOptions = {
    audience:"omega-test", policyVersion:"local-policy-v1",
    trustedKeys:[{issuer:"local-test-issuer",keyId:"ed25519-test-1",
      publicKey:publicKey.export({type:"spki",format:"pem"}),
      principals:["test-principal"],capabilities:[RATE_CAPABILITY,PHASE2_DAG_CAPABILITY,STATISTICS_CAPABILITY,MATRIX_CAPABILITY]}]
  };
  const signing = (request, overrides = {}) => {
    const normalized = prepareOmegaPhase2Task(request);
    const unsigned = {
      schema:"3xt-omega-authority/v1", issuer:"local-test-issuer", keyId:"ed25519-test-1",
      audience:authorityOptions.audience,
      ...Object.fromEntries(bindingKeys.map(key=>[key,normalized[key]])),
      nonce:`omega-local-nonce-${request.taskId}`,
      issuedAt:new Date(NOW-1_000).toISOString(), expiresAt:new Date(NOW+100_000).toISOString(),
      ...overrides
    };
    return {...unsigned,signature:sign(null,canonicalOmegaAuthorityPayload(unsigned),privateKey).toString("base64url")};
  };
  const store = () => new PrimeStore({path});
  const build = ({authorityOverrides = {}, ...overrides}={}) => {
    const now = overrides.now ?? (()=>NOW);
    return createOmegaPhase2Runtime({
      store:store(),authority:createOmegaAuthority({...authorityOptions,now,...authorityOverrides}),
      accountId:ACCOUNT,capacityUnits:1,sourceCommit:SOURCE,now,enabled:true,...overrides
    });
  };
  return {directory,path,store,build,signing,authorityOptions};
}
const assertStatus = (response,status) => assert.equal(response.status,status,JSON.stringify(response));
const assertBlocked = (response) => {
  assert.ok(["BLOCKED","RECOVERY_REQUIRED","UNCERTAIN"].includes(response.status),JSON.stringify(response));
  assert.equal(response.receipt,undefined);
};

test("signed governed 84 ÷ 2 persists a single claim, settlement and JACKBOT event; replay returns that receipt", async t => {
  const {store,build,signing,path} = await setup(t);
  const request = wire(), proof = signing(request);
  const first = await build().process(request,proof);
  assertStatus(first,"COMPLETED");
  assert.deepEqual(first.receipt.result,{rate:42});
  const rows = await store().readAll();
  assert.deepEqual(rows.map(row=>row.key),[ACCOUNT_KEY,RESERVE_KEY,CLAIM_KEY,SETTLE_KEY,EVENT_KEY]);
  const bus = createJackbotEventStore({store:store()});
  assert.equal((await bus.list({limit:10})).total,1);
  const before = await readFile(path);
  const reopened = build();
  const replay = await reopened.process(wire(),proof);
  assertStatus(replay,"REPLAYED");
  assert.deepEqual(replay.receipt,first.receipt);
  assert.deepEqual(await readFile(path),before);
  const status = await reopened.status();
  assertStatus(status,"OK");
  assert.equal(status.capacityUnits,1);
  assert.equal(status.committedUnits,1);
  assert.equal(status.reservedUnits,0);
  assert.equal(status.availableUnits,0);
  assert.equal(status.taskCount,1);
});

test("three connected capabilities share one signed DAG reservation and one deterministic settlement", async t => {
  const {build,signing,store} = await setup(t);
  const request = dagRequest();
  const proof = signing(request);
  const result = await build({capacityUnits:7}).process(request,proof);
  assertStatus(result,"COMPLETED");
  assert.deepEqual(result.receipt.result.output,{rate:42});
  assert.equal(new Set(result.receipt.result.steps.map(step=>step.capabilityId)).size,3);
  const reopened = build({capacityUnits:7});
  const replay = await reopened.process(request,proof);
  assertStatus(replay,"REPLAYED");
  assert.deepEqual(replay.receipt,result.receipt);
  assert.equal((await reopened.status()).committedUnits,7);
  assert.equal((await store().readAll()).filter(row=>row.key===SETTLE_KEY).length,1);
});

test("a signed DAG parent grant cannot confer scopes for constituent capabilities", async t => {
  const {build,signing,path,authorityOptions} = await setup(t);
  const request=dagRequest();
  const trustedKeys=authorityOptions.trustedKeys.map(key=>({...key,capabilities:[PHASE2_DAG_CAPABILITY]}));
  const runtime=build({capacityUnits:7,authorityOverrides:{trustedKeys}});
  assertStatus(await runtime.process(request,signing(request)),"DENIED");
  await assert.rejects(readFile(path),{code:"ENOENT"});
});

for (const expectProjection of ["PUBLISHED","PENDING"]) {
  test(`fresh authenticated audit reads ${expectProjection} receipt after deadline without writing`, async t => {
    const {build,signing,path,store} = await setup(t);
    const request=wire(), original=signing(request);
    let storedResult;
    if (expectProjection==="PENDING") {
      const actual=store();
      const interrupted=build({store:{
        open:()=>actual.open(),readAll:()=>actual.readAll(),
        async put(row) {
          const saved=await actual.put(row);
          if (row.key===SETTLE_KEY) throw new Error("stop before event projection");
          return saved;
        }
      }});
      assertBlocked(await interrupted.process(request,original));
      storedResult=(await store().readAll()).find(row=>row.key===SETTLE_KEY).value.receipt;
    } else {
      const completed=await build().process(request,original);
      assertStatus(completed,"COMPLETED");
      storedResult=completed.receipt;
    }
    const late=NOW+121_000;
    const fresh=signing(request,{nonce:"independent-fresh-audit-nonce",
      issuedAt:new Date(late-1_000).toISOString(),expiresAt:new Date(late+60_000).toISOString()});
    const reader=build({now:()=>late});
    const before=await readFile(path);
    assertStatus(await reader.inspect(request,original),"DENIED");
    assertStatus(await reader.process(request,fresh),"DENIED");
    const audit=await reader.inspect(request,fresh);
    assertStatus(audit,"VERIFIED_LOCAL_RECORD");
    assert.equal(audit.projection,expectProjection);
    assert.deepEqual(audit.receipt,storedResult);
    assert.deepEqual(await readFile(path),before);
  });
}

test("default-off, fake ALLOW, untrusted claimant, task mutation, expired and revoked credentials do not initialize the account", async t => {
  const {build,signing,path} = await setup(t);
  const request = wire(), proof = signing(request);
  assertStatus(await build({enabled:false}).process(request,proof),"DENIED");
  assertStatus(await build().process(request,{status:"ALLOW",role:"ADMIN"}),"DENIED");
  assertStatus(await build().process(request,{...proof,issuer:"untrusted"}),"DENIED");
  assertStatus(await build().process(wire("other"),proof),"DENIED");
  assertStatus(await build().process(wire("one",{input:{quantity:85,duration:2}}),proof),"DENIED");
  assertStatus(await build({now:()=>NOW+105_000}).process(request,proof),"DENIED");
  assertStatus(await build({authorityOverrides:{isRevoked:()=>true}}).process(request,proof),"DENIED");
  assertStatus(await build({authorityOverrides:{isEmergencyStopped:()=>true}}).process(request,proof),"DENIED");
  await assert.rejects(readFile(path),{code:"ENOENT"});
});

test("concurrent distinct requests cannot overspend a one-unit durable account", async t => {
  const {store,build,signing} = await setup(t);
  const runtime = build();
  const requests = Array.from({length:8},(_,i)=>wire(`task-${i}`));
  const results = await Promise.all(requests.map(task=>runtime.process(task,signing(task))));
  assert.equal(results.filter(result=>result.status==="COMPLETED").length,1);
  assert.ok(results.every(result=>["COMPLETED","DENIED"].includes(result.status)),JSON.stringify(results));
  const status = await runtime.status();
  assert.equal(status.committedUnits,1);
  assert.equal(status.availableUnits,0);
  assert.equal((await store().readAll()).filter(row=>row.key===SETTLE_KEY).length,1);
});

test("separately opened PrimeStore owners cannot both settle the same one-unit account", async t => {
  const {store,build,signing} = await setup(t);
  const first = wire("first"), second = wire("second");
  const results = await Promise.all([
    build().process(first,signing(first)),build().process(second,signing(second))
  ]);
  assert.equal(results.filter(result=>result.status==="COMPLETED").length,1,JSON.stringify(results));
  assert.equal((await store().readAll()).filter(row=>row.key===SETTLE_KEY).length,1);
  assert.equal((await build().status()).availableUnits,0);
});

test("restart refuses reused nonce and fingerprints that change task or idempotency identity", async t => {
  const {build,signing,path} = await setup(t);
  const request = wire();
  const proof = signing(request);
  assertStatus(await build({capacityUnits:4}).process(request,proof),"COMPLETED");
  const before = await readFile(path);
  const candidate = wire("second");
  assertStatus(await build({capacityUnits:4}).process(candidate,signing(candidate,{nonce:proof.nonce})),"DENIED");
  const changed = wire("one",{input:{quantity:85,duration:2}});
  assertStatus(await build({capacityUnits:4}).process(changed,signing(changed,{nonce:"different-nonce-allowed-length"})),"DENIED");
  const reused = wire("third",{idempotencyKey:request.idempotencyKey});
  assertStatus(await build({capacityUnits:4}).process(reused,signing(reused)),"DENIED");
  assert.deepEqual(await readFile(path),before);
});

for (const key of [RESERVE_KEY,CLAIM_KEY,SETTLE_KEY,EVENT_KEY]) {
  test(`lost fsynced acknowledgement after ${key} fails closed and restarts idempotently`, async t => {
    const {store,build,signing,path} = await setup(t);
    const request = wire(), proof = signing(request);
    const real = store();
    const wrapping = {
      open:()=>real.open(),readAll:()=>real.readAll(),
      async put(row) {
        const record = await real.put(row);
        if (row.key===key&&!record.duplicate) throw new Error("simulated lost acknowledgement");
        return record;
      }
    };
    const interrupted = build({store:wrapping});
    assertBlocked(await interrupted.process(request,proof));
    assertBlocked(await interrupted.process(request,proof));
    const before = await readFile(path);
    const reopened = build();
    const outcome = await reopened.process(request,proof);
    if (key===CLAIM_KEY) {
      assertBlocked(outcome);
      assert.equal((await reopened.status()).committedUnits,0);
      assert.equal((await reopened.status()).reservedUnits,1);
      assert.deepEqual(await readFile(path),before);
    } else {
      assertStatus(outcome,key===RESERVE_KEY?"COMPLETED":"REPLAYED");
      assert.equal(outcome.receipt.result.rate,42);
      assert.equal((await reopened.status()).committedUnits,1);
      assert.equal((await store().readAll()).filter(row=>row.key===SETTLE_KEY).length,1);
      assert.equal((await store().readAll()).filter(row=>row.key===EVENT_KEY).length,1);
    }
  });
}

test("expiry releases only unclaimed reservations, never a claim with uncertain execution", async t => {
  const {store,build,signing} = await setup(t);
  const submitUntil = async (request, stopAt) => {
    const actual=store();
    const instance=build({capacityUnits:2,store:{
      open:()=>actual.open(),readAll:()=>actual.readAll(),
      async put(row) {
        const saved=await actual.put(row);
        if (row.key===stopAt&&!saved.duplicate) throw new Error("stop after persisted transition");
        return saved;
      }
    }});
    assertBlocked(await instance.process(request,signing(request)));
  };
  await submitUntil(wire("unclaimed"),RESERVE_KEY);
  await submitUntil(wire("claimed"),CLAIM_KEY);
  const late=NOW+101_000;
  const reopened=build({capacityUnits:2,now:()=>late});
  const before=await reopened.status();
  assert.equal(before.availableUnits,0);
  assert.equal(before.reservedUnits,2);
  const expired=await reopened.expireUnclaimed();
  assertStatus(expired,"OK");
  assert.equal(expired.released,1);
  const after=await reopened.status();
  assert.equal(after.reservedUnits,1);
  assert.equal(after.availableUnits,1);
  assert.equal(after.committedUnits,0);
  assert.equal((await reopened.expireUnclaimed()).released,0);
  const released=(await store().readAll()).filter(row=>row.key==="omega2-released-v1");
  assert.equal(released.length,1);
  assert.equal(released[0].value.taskId,"unclaimed");
  const newTask=wire("after-expiry",{deadline:late+90_000});
  const renewed=signing(newTask,{issuedAt:new Date(late-1_000).toISOString(),
    expiresAt:new Date(late+60_000).toISOString()});
  assertStatus(await reopened.process(newTask,renewed),"COMPLETED");
  assert.equal((await reopened.status()).reservedUnits,1);
  assert.equal((await reopened.status()).committedUnits,1);
});

for (const stopAfter of [RESERVE_KEY,CLAIM_KEY]) {
  test(`emergency stop is rechecked after durable ${stopAfter}, before local computation`, async t => {
    const {store,build,signing} = await setup(t);
    let stopped=false;
    const actual=store();
    const runtime=build({authorityOverrides:{isEmergencyStopped:()=>stopped},store:{
      open:()=>actual.open(),readAll:()=>actual.readAll(),
      async put(row) {
        const saved=await actual.put(row);
        if (row.key===stopAfter) stopped=true;
        return saved;
      }
    }});
    const request=wire();
    const outcome=await runtime.process(request,signing(request));
    assertStatus(outcome,stopAfter===RESERVE_KEY?"DENIED":"RECOVERY_REQUIRED");
    assert.equal(outcome.receipt,undefined);
    const rows=await store().readAll();
    assert.equal(rows.at(-1).key,stopAfter);
    assert.ok(!rows.some(row=>row.key===SETTLE_KEY||row.key===EVENT_KEY));
  });
}

test("durable account identity or capacity cannot be changed on restart", async t => {
  const {build,signing,path} = await setup(t);
  const first=wire();
  assertStatus(await build().process(first,signing(first)),"COMPLETED");
  const before=await readFile(path);
  const second=wire("capacity-change");
  for (const update of [{capacityUnits:2},{accountId:"unexpected-other-account"}]) {
    const wrong=build(update);
    assertBlocked(await wrong.status());
    assertBlocked(await wrong.process(second,signing(second)));
    assert.deepEqual(await readFile(path),before);
  }
  assert.equal((await build().status()).availableUnits,0);
});

test("tampering with a persisted task result cannot yield a replay or cause a journal rewrite", async t => {
  const {build,signing,path} = await setup(t);
  const request = wire(), proof = signing(request);
  assertStatus(await build().process(request,proof),"COMPLETED");
  const journal = await readFile(path,"utf8");
  const tampered = journal.replace('"rate":42','"rate":999');
  assert.notEqual(tampered,journal);
  await writeFile(path,tampered);
  assertBlocked(await build().process(request,proof));
  assert.equal(await readFile(path,"utf8"),tampered);
});

test("audit rejects an exact JACKBOT envelope stored under a wrong identity despite a valid journal hash chain", async t => {
  const {build,store,signing,directory} = await setup(t);
  const request=wire(), proof=signing(request);
  assertStatus(await build().process(request,proof),"COMPLETED");
  const alternatePath=join(directory,"wrong-event-id.jsonl");
  const alternate=new PrimeStore({path:alternatePath});
  for (const row of await store().readAll()) {
    await alternate.put({key:row.key,value:row.value,idempotencyKey:row.key===EVENT_KEY?"incorrect-event-address":row.id});
  }
  assert.equal((await alternate.verify()).ok,true);
  const before=await readFile(alternatePath);
  assertBlocked(await build({store:alternate}).inspect(request,proof));
  assert.deepEqual(await readFile(alternatePath),before);
});

const childSource = `
  import {PrimeStore} from ${JSON.stringify(new URL("../../kratt-core/src/prime-store.mjs",import.meta.url).href)};
  import {createOmegaAuthority} from ${JSON.stringify(new URL("../src/omega/phase2-authority.mjs",import.meta.url).href)};
  import {createOmegaPhase2Runtime} from ${JSON.stringify(new URL("../src/omega/phase2-runtime.mjs",import.meta.url).href)};
  const {path,key,options,authorityOptions,request,proof,clock}=JSON.parse(process.argv[1]);
  const actual=new PrimeStore({path});
  const store={
    open:()=>actual.open(),readAll:()=>actual.readAll(),
    async put(row) {
      const saved=await actual.put(row);
      if (row.key===key&&!saved.duplicate) process.kill(process.pid,"SIGKILL");
      return saved;
    }
  };
  const now=()=>clock;
  const authority=createOmegaAuthority({...authorityOptions,now});
  const runtime=createOmegaPhase2Runtime({...options,store,authority,now});
  process.stdout.write(JSON.stringify(await runtime.process(request,proof)));
`;

for (const key of [RESERVE_KEY,CLAIM_KEY,SETTLE_KEY,EVENT_KEY]) {
  test(`SIGKILL after fsync at ${key} leaves only recoverable durable state`, async t => {
    const {path,store,build,signing,authorityOptions} = await setup(t);
    const request = wire(), proof = signing(request);
    const options={enabled:true,accountId:ACCOUNT,capacityUnits:1,sourceCommit:SOURCE};
    await assert.rejects(exec(process.execPath,["--input-type=module","--eval",childSource,
      JSON.stringify({path,key,options,authorityOptions,request,proof,clock:NOW})],{timeout:10_000}),
    error=>error.signal==="SIGKILL"&&!error.killed);
    assert.equal((await store().readAll()).at(-1).key,key);
    const outcome=await build().process(request,proof);
    if (key===CLAIM_KEY) {
      assertBlocked(outcome);
      assert.equal((await store().readAll()).filter(row=>row.key===SETTLE_KEY).length,0);
    } else {
      assertStatus(outcome,key===RESERVE_KEY?"COMPLETED":"REPLAYED");
      assert.equal(outcome.receipt.result.rate,42);
      assert.equal((await store().readAll()).filter(row=>row.key===SETTLE_KEY).length,1);
      assert.equal((await store().readAll()).filter(row=>row.key===EVENT_KEY).length,1);
    }
  });
}

test("fresh authorization repairs a late projection without re-execution or a second settlement",async t=>{
  const f=await setup(t);
  const task=wire("late-projection-reconcile");
  const grant=f.signing(task);
  const original=new PrimeStore({path:f.path});
  const interrupted=f.build({store:{
    open:()=>original.open(),readAll:()=>original.readAll(),
    put:async args=>{
      if (args.key==="jackbot-event-v1") throw Error("PROJECTION_INTERRUPTED");
      return original.put(args);
    }
  }});
  assert.equal((await interrupted.process(task,grant)).status,"BLOCKED");
  const later=task.deadline+1000;
  const newGrant=f.signing(task,{nonce:"fresh-projection-audit-01",issuedAt:new Date(later-1).toISOString(),
    expiresAt:new Date(later+1000).toISOString()});
  const resumed=f.build({now:()=>later});
  assert.equal((await resumed.inspect(task,newGrant)).projection,"PENDING");
  assert.equal((await resumed.reconcileProjection(task,newGrant)).status,"RECONCILED_LOCAL_PROJECTION");
  assert.equal((await resumed.inspect(task,newGrant)).projection,"PUBLISHED");
  assert.equal((await resumed.reconcileProjection(task,newGrant)).status,"RECONCILED_LOCAL_PROJECTION");
  const rows=await new PrimeStore({path:f.path}).readAll();
  for(const key of ["omega2-reserved-v1","omega2-claimed-v1","omega2-settled-v1","jackbot-event-v1"])
    assert.equal(rows.filter(r=>r.key===key).length,1);
});

test("Phase II gateway exposes signed local submit/status/receipt and rejects external routes", async t => {
  const {store,signing,authorityOptions}=await setup(t);
  const build=()=>createGovernedPhase2Gateway({store:store(),principalRef:"test-principal",
    authority:createOmegaAuthority({...authorityOptions,now:()=>NOW}),accountId:ACCOUNT,
    capacityUnits:1,sourceCommit:SOURCE,now:()=>NOW,enabled:true});
  const task=wire(), credential=signing(task);
  const request={schema:PHASE2_GATEWAY_SCHEMA,providerId:"genesis-local",task,credential};
  const gateway=build();
  assert.equal(gateway.discover().local.length,11);
  assert.equal((await gateway.submit({...request,providerId:"openai"})).status,"DENIED");
  assert.equal((await gateway.submit({...request,task:{...task,principalId:"other"}})).status,"DENIED");
  assert.equal((await gateway.submit({...request,credential:{...credential,signature:"invalid"}})).status,"DENIED");
  assert.equal((await store().readAll()).length,0);
  const first=await gateway.submit(request);
  assert.equal(first.status,"COMPLETED",JSON.stringify(first));
  assert.deepEqual(first.receipt.result,{rate:42});
  assert.equal(first.continuum.receiptDigest,first.receipt.receiptDigest);
  assert.equal(first.continuum.external_attestation,false);
  assert.equal(projectOmegaExecutionEvidence({...first,receipt:{...first.receipt,result:{rate:43}}}),null);
  const reopened=build();
  assert.equal((await reopened.status(request)).status,"SETTLED");
  const saved=await reopened.receipt(request);
  assert.deepEqual(saved.receipt,first.receipt);
  assert.deepEqual(saved.continuum,first.continuum);
  assert.equal((await reopened.reconcile(request)).status,"RECONCILED_LOCAL_PROJECTION");
  assert.equal((await reopened.submit(request)).status,"REPLAYED");
  assert.equal((await store().readAll()).length,5);
});
