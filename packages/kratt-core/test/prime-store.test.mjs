import test from "node:test"; import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"; import { tmpdir } from "node:os"; import { join } from "node:path";
import { PrimeStore } from "../src/prime-store.mjs";
test("persists records and deduplicates idempotency keys", async()=>{const d=await mkdtemp(join(tmpdir(),"prime-store-"));try{const path=join(d,"journal.ndjson"),s=new PrimeStore({path});await s.put({idempotencyKey:"req-1",key:"memory.fact",value:{x:1}});assert.equal((await s.put({idempotencyKey:"req-1",key:"memory.fact",value:{x:2}})).duplicate,true);const reopened=new PrimeStore({path});assert.equal((await reopened.readAll()).length,1);}finally{await rm(d,{recursive:true,force:true});}});
test("rejects malformed idempotency keys",async()=>{const d=await mkdtemp(join(tmpdir(),"prime-store-"));try{await assert.rejects(new PrimeStore({path:join(d,"j")}).put({idempotencyKey:"*",key:"k",value:1}),/STORE_KEY_INVALID/);}finally{await rm(d,{recursive:true,force:true});}});

test("repairs a verified newline-less journal tail before appending",async()=>{
  const d=await mkdtemp(join(tmpdir(),"prime-store-tail-"));
  try {
    const path=join(d,"journal.ndjson");
    const store=new PrimeStore({path});
    await store.put({idempotencyKey:"tail-1",key:"memory.fact",value:{x:1}});
    const raw=await readFile(path,"utf8");
    assert.equal(raw.endsWith("\n"),true);
    await writeFile(path,raw.slice(0,-1),"utf8");

    const resumed=new PrimeStore({path});
    await resumed.put({idempotencyKey:"tail-2",key:"memory.fact",value:{x:2}});
    const recovered=new PrimeStore({path});
    const entries=await recovered.readAll();
    assert.equal(entries.length,2);
    assert.deepEqual(entries.map(x=>x.id),["tail-1","tail-2"]);
    assert.equal((await recovered.verify()).ok,true);
  } finally { await rm(d,{recursive:true,force:true}); }
});

test("concurrent PrimeStore instances never corrupt a shared journal",async()=>{
  const d=await mkdtemp(join(tmpdir(),"prime-store-lock-"));
  try {
    const path=join(d,"journal.ndjson");
    const stores=[new PrimeStore({path}),new PrimeStore({path})];
    const outcomes=await Promise.allSettled(stores.map((store,i)=>
      store.put({idempotencyKey:"parallel-"+i,key:"memory.fact",value:{i}})
    ));
    for(const outcome of outcomes) {
      if(outcome.status==="rejected") {
        assert.match(String(outcome.reason?.message),/STORE_WRITER_LOCKED|STORE_JOURNAL_CHANGED/);
      }
    }
    const recovered=new PrimeStore({path});
    const entries=await recovered.readAll();
    assert.equal(entries.length,outcomes.filter(x=>x.status==="fulfilled").length);
    assert.equal((await recovered.verify()).ok,true);
  } finally { await rm(d,{recursive:true,force:true}); }
});
