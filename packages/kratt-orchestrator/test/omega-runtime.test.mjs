import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp, readFile, rm, writeFile, symlink} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {fileURLToPath} from "node:url";
import {PrimeStore} from "../../kratt-core/src/prime-store.mjs";
import {verifyEvidenceCardDigest} from "../../kratt-core/src/evidence-integrity.mjs";
import {createJackbotEventStore} from "../src/jackbot-event-store.mjs";
import {createOmegaLocalRuntime} from "../src/omega/local-runtime.mjs";
import {OMEGA_REQUEST_SCHEMA, RATE_CAPABILITY, verifyOmegaReceipt} from "../src/omega/contract-rate.mjs";

const request = (taskId = "test-rate", quantity = 12, duration = 3) =>
  ({schema:OMEGA_REQUEST_SCHEMA,taskId,capabilityId:RATE_CAPABILITY,input:{quantity,duration}});
const cli = fileURLToPath(new URL("../../../scripts/omega-local.mjs", import.meta.url));
const exec = promisify(execFile);

async function setup(t) {
  const dir = await mkdtemp(join(tmpdir(), "omega-rate-"));
  t.after(() => rm(dir,{recursive:true,force:true}));
  const path = join(dir,"result.jsonl");
  const store = () => new PrimeStore({path});
  return {dir,path,store,build:(options={})=>createOmegaLocalRuntime({store:store(),localMode:true,computeUnits:1,...options})};
}

test("local calculation binds digest, verifies persisted receipt and projects one JACKBOT event", async t => {
  const {build,store} = await setup(t);
  const out = await build().process(request());
  assert.equal(out.status,"RECORDED",JSON.stringify(out));
  assert.equal(out.receipt.result.rate,4);
  assert.equal(out.authority,"NONE");
  assert.equal(out.dispatchAllowed,false);
  assert.equal(out.providerConnected,false);
  assert.equal(out.fundsReserved,false);
  assert.equal(out.budget.simulated,true);
  assert.equal(verifyOmegaReceipt(request(),out.receipt),true);
  assert.equal(verifyEvidenceCardDigest(out.evidence).ok,true);
  assert.equal((await store().verify()).count,2);
  const page = await createJackbotEventStore({store:store()}).list({sourceId:"omega",limit:1});
  assert.equal(page.total,1);
  assert.equal(page.items[0].eventType,"omega.calculation.recorded");
  assert.equal(page.items[0].evidenceRef,out.evidence.contentDigest);
  assert.ok(out.trace.stages.some(s=>s.stage==="COMPUTE" && s.outcome==="PASS"));
  assert.ok(out.trace.stages.every(s=>!Object.hasOwn(s,"payload")));
});

test("disabled host, invalid schema, provider selection and insufficient local budget never write", async t => {
  const {build,path} = await setup(t);
  assert.equal((await build({localMode:false}).process(request())).reason,"OFFLINE_MODE_DISABLED");
  assert.equal((await build({computeUnits:0}).process(request())).reason,"INSUFFICIENT_LOCAL_COMPUTE_UNITS");
  assert.equal((await build().process(request("test-rate",5,0))).reason,"INVALID_REQUEST");
  assert.equal((await build().process({...request(),provider:"openai"})).reason,"INVALID_REQUEST");
  assert.equal((await build().process({...request(),approval:{decision:"ALLOW"}})).reason,"INVALID_REQUEST");
  await assert.rejects(readFile(path),{code:"ENOENT"});
});

test("same identity with a different input is denied; exact retry after restart is not rerun", async t => {
  const {build,path} = await setup(t);
  const first = await build().process(request());
  const original = await readFile(path);
  const retry = await build().process(request());
  assert.equal(retry.status,"REPLAYED");
  assert.equal(retry.budget.newlyRecorded,false);
  assert.equal(retry.journal.projectionDuplicate,true);
  assert.deepEqual(retry.receipt,first.receipt);
  assert.deepEqual(retry.evidence,first.evidence);
  assert.ok(!retry.trace.stages.some(s=>s.stage==="COMPUTE"));
  const denied = await build().process(request("test-rate",10,3));
  assert.equal(denied.reason,"TASK_ID_ALREADY_BOUND");
  assert.deepEqual(await readFile(path),original);
});

test("concurrent callers in one owner serialize without duplicate computation or journal entry", async t => {
  const {build,store} = await setup(t);
  const runtime = build();
  const mutable = request();
  const results = Promise.all([runtime.process(mutable),runtime.process(request()),runtime.process(request("other"))]);
  mutable.input.quantity = 999;
  const [one,replay,other] = await results;
  assert.deepEqual([one.status,replay.status,other.status],["RECORDED","REPLAYED","RECORDED"]);
  assert.equal(one.receipt.result.rate,4);
  assert.equal((await store().verify()).count,4);
});

for (const journalKey of ["omega-local-calculation-v1","jackbot-event-v1"]) {
  test(`lost durable acknowledgement at ${journalKey} blocks until restart; repair is idempotent`, async t => {
    const {build,store} = await setup(t);
    const actual = store();
    const injected = {open:()=>actual.open(),readAll:()=>actual.readAll(),
      async put(record) {
        const saved = await actual.put(record);
        if (record.key === journalKey && !saved.duplicate) throw Error("synthetic lost acknowledgement");
        return saved;
      }};
    const old = build({store:injected});
    const uncertain = await old.process(request());
    assert.equal(uncertain.status,"BLOCKED");
    assert.equal(uncertain.receipt,undefined);
    assert.equal((await old.process(request())).reason,"REOPEN_JOURNAL_REQUIRED");
    const recovered = await build().process(request());
    assert.equal(recovered.status,"REPLAYED",JSON.stringify(recovered));
    assert.equal(recovered.receipt.result.rate,4);
    assert.ok(!recovered.trace.stages.some(s=>s.stage==="COMPUTE"));
    assert.equal((await store().verify()).count,2);
  });
}

test("tampered disk journal blocks without overwriting or blessing the previous output", async t => {
  const {build,path} = await setup(t);
  assert.equal((await build().process(request())).status,"RECORDED");
  const tampered = (await readFile(path,"utf8")).replace('"rate":4','"rate":999');
  await writeFile(path,tampered);
  const out = await build().process(request());
  assert.equal(out.status,"BLOCKED");
  assert.equal(out.receipt,undefined);
  assert.equal(await readFile(path,"utf8"),tampered);
});

test("real CLI uses chosen on-disk journal, refuses symlink and rejects an oversized request", async t => {
  const {dir,path} = await setup(t);
  const input = join(dir,"task.json");
  const twice = ["--allow-local-computation","1",input,path];
  await writeFile(input,JSON.stringify(request("real-cli",90,10)));
  assert.equal(JSON.parse((await exec(process.execPath,[cli,...twice])).stdout).status,"RECORDED");
  assert.equal(JSON.parse((await exec(process.execPath,[cli,...twice])).stdout).status,"REPLAYED");
  const other = join(dir,"unsafe");
  await symlink(path,other);
  await assert.rejects(exec(process.execPath,[cli,...twice.slice(0,3),other]),{code:2});
  await writeFile(input," ".repeat(2049));
  await assert.rejects(exec(process.execPath,[cli,...twice]),{code:2});
});

test("strict CLI rejects duplicate escaped keys; read-only audit view matches actual durable receipt", async t => {
  const {dir,path,build} = await setup(t);
  const input = join(dir,"request.json");
  const raw = request();
  await writeFile(input,JSON.stringify(raw).replace('"quantity":12','"quantity":12,"quanti\\u0074y":90'));
  await assert.rejects(exec(process.execPath,[cli,"--allow-local-computation","1",input,path]),{code:2});
  await assert.rejects(readFile(path),{code:"ENOENT"});
  await writeFile(input,JSON.stringify(raw));
  await assert.rejects(exec(process.execPath,[cli,"--inspect",input,path]),error =>
    error.code === 1 && JSON.parse(error.stdout).status === "MISSING");
  const result = await build().process(raw);
  const before = await readFile(path);
  const view = await exec(process.execPath,[cli,"--inspect-html",input,path]);
  assert.match(view.stdout,/VERIFIED_LOCAL_RECORD/);
  assert.match(view.stdout,/Content-Security-Policy/);
  assert.ok(view.stdout.includes(result.receipt.receiptDigest));
  assert.ok(!view.stdout.includes("<script"));
  assert.deepEqual(await readFile(path),before);
});

test("audit HTML encodes diagnostics as text", async () => {
  const {renderOmegaAuditView} = await import("../src/omega/audit-view.mjs");
  const html = renderOmegaAuditView({status:"DENY",reason:'"><script>alert(1)</script>'});
  assert.match(html,/&lt;script&gt;/);
  assert.ok(!html.includes("<script>"));
});

test("pure arithmetic underflow is denied without wedging the active owner", async t => {
  const {build,path} = await setup(t);
  const runtime = build();
  const denied = await runtime.process(request("underflow",Number.MIN_VALUE,1e12));
  assert.equal(denied.reason,"LOCAL_COMPUTATION_REJECTED");
  assert.equal(denied.status,"DENY");
  await assert.rejects(readFile(path),{code:"ENOENT"});
  assert.equal((await runtime.process(request())).status,"RECORDED");
});

test("recovery of missing projection at row capacity does not append", async t => {
  const {build,store} = await setup(t);
  const actual = store();
  const interrupted = build({store:{open:()=>actual.open(),readAll:()=>actual.readAll(),
    async put(record) {
      const saved = await actual.put(record);
      if (record.key === "omega-local-calculation-v1") throw Error("stop after receipt");
      return saved;
    }}});
  assert.equal((await interrupted.process(request())).status,"BLOCKED");
  assert.equal((await store().verify()).count,1);
  const reopened = store();
  const filler = Array.from({length:1023},(_,i)=>({id:`fixture-${i}`,key:"fixture-unrelated"}));
  const capped = build({store:{open:()=>reopened.open(),
    readAll:async()=>[...await reopened.readAll(),...filler],
    put:()=>assert.fail("journal must not append above cap")}});
  assert.equal((await capped.process(request())).reason,"LOCAL_JOURNAL_CAPACITY");
  assert.equal((await store().verify()).count,1);
});

test("audit does not bless a canonical event body under a wrong storage identity", async t => {
  const {dir,build,store} = await setup(t);
  assert.equal((await build().process(request())).status,"RECORDED");
  const [record, projection] = await store().readAll();
  const alternate = new PrimeStore({path:join(dir,"alternate.jsonl")});
  await alternate.put({idempotencyKey:record.id,key:record.key,value:record.value});
  await alternate.put({idempotencyKey:"incorrect-jackbot-id",key:projection.key,value:projection.value});
  const {inspectOmegaReceipt} = await import("../src/omega/local-runtime.mjs");
  const checked = await inspectOmegaReceipt(alternate,request());
  assert.equal(checked.status,"BLOCKED");
  assert.equal(checked.receipt,undefined);
  assert.equal((await alternate.verify()).count,2);
});
