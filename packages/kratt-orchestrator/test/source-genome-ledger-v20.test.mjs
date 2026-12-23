import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { buildSourceGenomeSnapshot, compareSourceGenomes, fingerprintSourceFile, recordSourceGenomeSnapshot } from '../src/nexus/source-genome-ledger-v20.mjs';
import { buildRegistry as buildNexusRegistry, buildSourceGenomeSnapshot as buildAdapterSnapshot } from '../src/nexus/source-genome-api-v20.mjs';

const hash = (value, alg='sha1') => createHash(alg).update(value).digest('hex');
const repo = { provider:'github', repositoryId:1440426380, ownerId:301587961,
  fullName:'antonioportfelli-boop/KRATT-PRIME', canonicalUrl:'https://github.com/antonioportfelli-boop/KRATT-PRIME',
  visibility:'public', defaultBranch:'main' };
const revision = { commitSha:'a'.repeat(40), treeSha:'b'.repeat(40), parentShas:['c'.repeat(40)],
  refs:[{name:'main',commitSha:'a'.repeat(40)},{name:'work/feature',commitSha:'c'.repeat(40)}] };
const file = (path, text, classification='SOURCE') => ({ path, bytes:new TextEncoder().encode(text), language:'JavaScript', classification });
const snapshot = (items=[file('src/a.mjs','export const a=1;\n'), file('test/a.test.mjs','test(1)\n','TEST')]) =>
  buildSourceGenomeSnapshot({ repository:repo, revision, files:items });


test('public NEXUS adapter exposes the existing registry and source-genome API', () => {
  assert.equal(typeof buildNexusRegistry, 'function');
  assert.equal(buildAdapterSnapshot, buildSourceGenomeSnapshot);
});

test('source paths and refs use locale-independent ordinal ordering', () => {
  const mixedRevision = {
    ...revision,
    refs: [
      { name:'a', commitSha:revision.commitSha },
      { name:'A', commitSha:revision.parentShas[0] },
    ],
  };
  const ordered = buildSourceGenomeSnapshot({
    repository:repo,
    revision:mixedRevision,
    files:[file('src/a.mjs','lower\n'), file('src/A.mjs','upper\n')],
  });
  assert.deepEqual(ordered.revision.refs.map(ref => ref.name), ['A','a']);
  assert.deepEqual(ordered.files.map(item => item.path), ['src/A.mjs','src/a.mjs']);
});

test('measures exact Git blob identity and independent SHA-256 from bytes', () => {
  const bytes = Buffer.from('hello\n');
  const result = fingerprintSourceFile({path:'src/hello.mjs',bytes,language:'JavaScript'});
  assert.equal(result.gitBlobSha,hash(Buffer.concat([Buffer.from('blob 6\0'),bytes])));
  assert.equal(result.sha256,hash(bytes,'sha256'));
  assert.equal(result.lineCount,1);
});

test('builds deterministic snapshot, language metrics and explicit unknown logical LOC', () => {
  const a = snapshot(), b = snapshot();
  assert.equal(a.snapshotId,b.snapshotId);
  assert.equal(a.metrics.sourceFiles,1);
  assert.equal(a.metrics.testFiles,1);
  assert.equal(a.metrics.physicalSourceLines,1);
  assert.equal(a.metrics.logicalSourceLines,null);
  assert.equal(a.manifestSha256.length,64);
});

test('counts duplicate source blobs by bytes rather than filenames', () => {
  const a = snapshot([file('src/a.mjs','same'),file('src/b.mjs','same')]);
  assert.equal(a.metrics.sourceFiles,2);
  assert.equal(a.metrics.uniqueSourceBlobs,1);
  assert.equal(a.metrics.duplicateSourceFiles,1);
});

for (const path of ['/abs.mjs','../escape.mjs','src/../../escape.mjs','src\\escape.mjs','src/./file.mjs']) {
  test('rejects unsafe path ' + path, () => assert.throws(() => fingerprintSourceFile(file(path,'x')), /SOURCE_PATH_INVALID/));
}

test('rejects identity substitution and malformed references', () => {
  assert.throws(() => buildSourceGenomeSnapshot({repository:{...repo,canonicalUrl:'https://gitlab.com/antonioportfelli-boop/KRATT-PRIME'},revision,files:[]}), /REPOSITORY_URL_INVALID/);
  assert.throws(() => buildSourceGenomeSnapshot({repository:repo,revision:{...revision,refs:[{name:'../main',commitSha:revision.commitSha}]},files:[]}), /REF_INVALID/);
});

test('access failure and 404 are not classified as deletion', () => {
  const prior=snapshot(), current=snapshot([file('src/a.mjs','changed\n')]);
  assert.deepEqual(compareSourceGenomes(prior,current,{currentAccess:'NOT_FOUND'}),
    {state:'UNKNOWN_NOT_FOUND',deletionConfirmed:false,reason:'NOT_FOUND_IS_NOT_DELETION_PROOF'});
  assert.equal(compareSourceGenomes(prior,current,{currentAccess:'ACCESS_DENIED'}).state,'BLOCKED');
});

test('compares removed, added and modified paths without claiming capability loss', () => {
  const prior=snapshot([file('src/a.mjs','old'),file('src/b.mjs','gone')]);
  const current=snapshot([file('src/a.mjs','new'),file('src/c.mjs','added')]);
  const diff=compareSourceGenomes(prior,current);
  assert.equal(diff.missingFiles.length,1);
  assert.equal(diff.newFiles.length,1);
  assert.equal(diff.modifiedFiles.length,1);
  assert.equal(diff.deletionConfirmed,false);
});

test('records one atomic append-only snapshot and releases transaction resources', async () => {
  const calls=[];
  const pool={connect:async()=>({query:async(sql,args)=>{
    calls.push(sql.trim().split(/\s+/).slice(0,3).join(' '));
    if(sql.includes('RETURNING snapshot_id')) return {rowCount:1,rows:[{snapshot_id:args[0]}]};
    if(sql.includes('SELECT path, git_blob_sha')) return {rowCount:2,rows:snapshot().files.map(f=>({...f,sizeBytes:String(f.sizeBytes),lineCount:f.lineCount===null?null:String(f.lineCount)}))};
    return {rowCount:1,rows:[]};
  },release:()=>calls.push('RELEASE')})};
  const result=await recordSourceGenomeSnapshot(pool,{repository:repo,revision,files:[file('src/a.mjs','export const a=1;\n'),file('test/a.test.mjs','test(1)\n','TEST')]});
  assert.equal(result.state,'RECORDED');
  assert.ok(calls.includes('BEGIN'));
  assert.ok(calls.includes('COMMIT'));
  assert.equal(calls.at(-1),'RELEASE');
});

test('rolls back on persistence mismatch', async () => {
  const calls=[];
  const pool={connect:async()=>({query:async(sql)=>{
    calls.push(sql.trim());
    if(sql.includes('RETURNING snapshot_id')) return {rowCount:1,rows:[]};
    if(sql.includes('SELECT path, git_blob_sha')) return {rowCount:0,rows:[]};
    return {rowCount:1,rows:[]};
  },release:()=>calls.push('RELEASE')})};
  await assert.rejects(recordSourceGenomeSnapshot(pool,{repository:repo,revision,files:[file('src/a.mjs','not-in-db')]}));
  assert.ok(calls.includes('ROLLBACK'));
});