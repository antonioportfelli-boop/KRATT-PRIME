import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { inspectStack, migrationCollisions, orderStack, runStackGuard } from "../src/stack-integrity.mjs";

const h = "a".repeat(40);
const lane = (id, head = h, expectedMergeBase = h, after = []) => ({id, head, expectedMergeBase, after});

test("stack ordering is deterministic and rejects unpinned, unknown, duplicate and cyclic lanes", () => {
  assert.deepEqual(orderStack([lane("C",h,h,["B"]),lane("B",h,h,["A"]),lane("A")]).map(x => x.id), ["A","B","C"]);
  assert.throws(() => orderStack([lane("A",h,h,["B"]),lane("B",h,h,["A"])]), /cycle/);
  assert.throws(() => orderStack([lane("A",h,h,["B"])]), /unknown/);
  assert.throws(() => orderStack([lane("A"),lane("A")]), /duplicate/);
  assert.throws(() => orderStack([lane("A","main")]), /invalid/);
});

test("migration numbers collide only within the same namespace", () => {
  const a = "core/migrations/0005_first.sql", b = "core/migrations/05_second.sql";
  assert.deepEqual(migrationCollisions([a,b,"other/migrations/0005_third.sql"]), [[a,b]]);
});

function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), "kratt-stack-test-"));
  t.after(() => rmSync(cwd,{recursive:true,force:true}));
  const git = (...args) => execFileSync("git",args,{cwd,encoding:"utf8",stdio:["ignore","pipe","pipe"]}).trim();
  git("init","--quiet","--initial-branch=baseline");
  git("config","user.name","Fixture");
  git("config","user.email","fixture@example.invalid");
  git("config","commit.gpgsign","false");
  const commit = (file, text) => {
    mkdirSync(dirname(join(cwd,file)),{recursive:true});
    writeFileSync(join(cwd,file),text);
    git("add",file); git("commit","-qm",file); return git("rev-parse","HEAD");
  };
  const base = commit("conflict.txt","baseline\n");
  return {base,cwd,git,commit};
}

test("isolated merge simulation obtains stable tree evidence without mutating the checkout or refs", t => {
  const {base,cwd,git,commit} = fixture(t);
  git("switch","-qc","lane-a",base);
  const a = commit("core/migrations/0005_a.sql","-- a\n");
  git("switch","-qc","lane-b",base);
  const b = commit("feature.txt","b\n");
  const before = git("show-ref");
  const manifest = {base,lanes:[lane("b",b,base,["a"]),lane("a",a,base)]};
  const result = inspectStack(manifest,cwd);
  assert.equal(result.structuralStatus,"CLEAN");
  assert.equal(result.mergeAuthorized,false);
  assert.equal(result.exactHeadCI,"NOT_RUN");
  assert.equal(result.releaseReadiness,"UNVERIFIED");
  assert.equal(inspectStack(manifest,cwd).reportDigest,result.reportDigest);
  assert.equal(git("show-ref"),before);
  assert.equal(git("status","--porcelain"),"");
  assert.equal(git("rev-parse","HEAD"),b);
  assert.throws(() => git("cat-file","-e",result.candidateCommit));
});

test("conflict, dependency block, migration collision and drift cannot become a clean result", t => {
  const {base,cwd,git,commit} = fixture(t);
  git("switch","-qc","lane-a",base);
  const a = commit("conflict.txt","a\n");
  git("switch","-qc","lane-b",base);
  const b = commit("conflict.txt","b\n");
  git("switch","-qc","lane-c",base);
  const c = commit("side.txt","c\n");
  const r = inspectStack({base,lanes:[lane("a",a,base),lane("b",b,base),lane("c",c,base,["b"]),lane("d",c,h)]},cwd);
  assert.deepEqual(r.lanes.map(x => x.state),["MERGE_TREE_CLEAN","MERGE_CONFLICT","DEPENDENCY_BLOCKED","MERGE_BASE_DRIFT"]);
  assert.equal(r.structuralStatus,"BLOCKED");
  git("switch","-qc","migrations",base);
  const m1 = commit("core/migrations/0005_a.sql","-- a\n");
  git("switch","-qc","migrations-b",base);
  const m2 = commit("core/migrations/05_b.sql","-- b\n");
  const m = inspectStack({base,lanes:[lane("a",m1,base),lane("b",m2,base)]},cwd);
  assert.equal(m.structuralStatus,"BLOCKED");
  assert.equal(m.migrationCollisions.length,1);
});

test("manifest file limit is checked before JSON parsing", t => {
  const {cwd} = fixture(t);
  const path = join(cwd,"large.json");
  writeFileSync(path,Buffer.alloc(64*1024+1,32));
  assert.throws(() => runStackGuard(path,cwd), /64 KiB/);
});
