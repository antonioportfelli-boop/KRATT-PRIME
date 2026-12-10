import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import {mkdtemp,readFile,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {PrimeStore} from "../src/prime-store.mjs";
import {verifyOmegaJournalArchive} from "../src/omega-journal-archive.mjs";
import {digestCanonicalRequest} from "../src/canonical-request.mjs";

const ZERO="0".repeat(64);
const JOURNAL="isolated-omega-archive";
function* pgRows(until,from=0,head=ZERO) {
  let previousHash=head;
  for (let sequence=from+1;sequence<=until;sequence++) {
    const payload={sequence,id:"entry-"+sequence,key:"archive-test",value:{z:sequence,a:"f"},
      previousHash};
    const hash=digestCanonicalRequest({journalId:JOURNAL,...payload},{maxBytes:66560}).digest.slice(7);
    yield {...payload,hash};
    previousHash=hash;
  }
}
function pinAt(end) {
  let head={sequence:0,hash:ZERO};
  for (const {sequence,hash} of pgRows(end)) head={sequence,hash};
  return head;
}
async function* linesUntil(end,from=0,head=ZERO) {
  for (const row of pgRows(end,from,head)) yield JSON.stringify(row);
}
const pg = expectedHead=>({format:"omega-postgres-v1",journalId:JOURNAL,expectedHead});

test("streamed PostgreSQL archive verifies 512, 513, and 10,000 synthetic rows against a separate pin",async()=>{
  for (const count of [512,513,10_000]) {
    const expected=pinAt(count);
    const checked=await verifyOmegaJournalArchive(linesUntil(count),pg(expected));
    assert.equal(checked.status,"PINNED_HASH_CHAIN_VERIFIED");
    assert.equal(checked.signed,false);
    assert.equal(checked.writerIdentityVerified,false);
    assert.equal(checked.verifiedRows,count);
    assert.equal(checked.fullSegments,Math.floor(count/512));
    assert.equal(checked.resumeCheckpoint.sequence,count-count%512);
    assert.equal(checked.hash,expected.hash);
  }
});

test("restart from an independently trusted whole-segment checkpoint matches uninterrupted verification",async()=>{
  const initial=await verifyOmegaJournalArchive(linesUntil(512),pg(pinAt(512)));
  const expected=pinAt(1025);
  const direct=await verifyOmegaJournalArchive(linesUntil(1025),pg(expected));
  const resumed=await verifyOmegaJournalArchive(linesUntil(1025,512,initial.hash),
    {...pg(expected),startCheckpoint:initial.resumeCheckpoint});
  assert.equal(resumed.verifiedRows,513);
  assert.equal(resumed.segmentDigest,direct.segmentDigest);
  assert.deepEqual(resumed.resumeCheckpoint,direct.resumeCheckpoint);
  await assert.rejects(()=>verifyOmegaJournalArchive(linesUntil(1025,512,initial.hash),
    {...pg(expected),startCheckpoint:{...initial.resumeCheckpoint,sequence:513}}),
  {code:"OMEGA_ARCHIVE_CHECKPOINT_INVALID"});
});

test("archive accepts actual PrimeStore bytes without converting the hash format",async t=>{
  const folder=await mkdtemp(join(tmpdir(),"omega-archive-"));
  t.after(()=>rm(folder,{recursive:true,force:true}));
  const path=join(folder,"log");
  const store=new PrimeStore({path});
  await store.put({idempotencyKey:"source",key:"archive-test",value:{z:2,a:1}});
  await store.put({idempotencyKey:"result",key:"archive-test",value:{rate:42}});
  const {count,headHash}=await store.verify();
  const rows=(await readFile(path,"utf8")).trimEnd().split("\n");
  const result=await verifyOmegaJournalArchive(rows,{format:"primestore-v1",expectedHead:{sequence:count,hash:headHash}});
  assert.equal(result.hash,headHash);
  assert.equal(result.verifiedRows,2);
  await assert.rejects(()=>verifyOmegaJournalArchive(rows,pg({sequence:count,hash:headHash})),
    {code:"OMEGA_ARCHIVE_ROW_HASH"});
});

test("verifier rejects wrong pins, truncated archives, and overlong streams",async()=>{
  const expected=pinAt(513);
  await assert.rejects(()=>verifyOmegaJournalArchive(linesUntil(513),pg()),{code:"OMEGA_ARCHIVE_INDEPENDENT_HEAD_REQUIRED"});
  await assert.rejects(()=>verifyOmegaJournalArchive(linesUntil(512),pg(expected)),
    {code:"OMEGA_ARCHIVE_TRUNCATED",sequence:513});
  await assert.rejects(()=>verifyOmegaJournalArchive(linesUntil(514),pg(expected)),
    {code:"OMEGA_ARCHIVE_EXTRA_ROW",sequence:514});
  await assert.rejects(()=>verifyOmegaJournalArchive(linesUntil(513),pg({...expected,hash:"a".repeat(64)})),
    {code:"OMEGA_ARCHIVE_PIN_MISMATCH",sequence:513});
  await assert.rejects(()=>verifyOmegaJournalArchive(linesUntil(513),{...pg(expected),journalId:"other"}),
    {code:"OMEGA_ARCHIVE_ROW_HASH",sequence:1});
});

test("corruption is localized to the first affected row without validating a prefix as a complete archive",async()=>{
  const expected=pinAt(600);
  async function* corrupted() {
    for (const row of pgRows(600)) {
      if (row.sequence===550) row.value.a="changed";
      yield JSON.stringify(row);
    }
  }
  await assert.rejects(()=>verifyOmegaJournalArchive(corrupted(),pg(expected)),
    {code:"OMEGA_ARCHIVE_ROW_HASH",sequence:550});
});

test("archive rejects duplicate fields, invalid chain predecessors and oversized input",async()=>{
  const row=pgRows(1).next().value, target=pg(pinAt(1));
  const good=JSON.stringify(row);
  await assert.rejects(()=>verifyOmegaJournalArchive([good.replace('"a":"f"', '"a":"bad","a":"f"')],target),
    {code:"OMEGA_ARCHIVE_ROW_SHAPE"});
  const altered={...row,previousHash:createHash("sha256").update("wrong").digest("hex")};
  await assert.rejects(()=>verifyOmegaJournalArchive([JSON.stringify(altered)],target),
    {code:"OMEGA_ARCHIVE_CHAIN"});
  await assert.rejects(()=>verifyOmegaJournalArchive([" ".repeat(66_561)],target),
    {code:"OMEGA_ARCHIVE_ROW_SIZE_OR_TYPE"});
});
