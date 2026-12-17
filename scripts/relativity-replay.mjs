// Read-only verifier for the disposable two-record DRC exercise.
// Trust requires an independently provided key fingerprint and source SHA.
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import assert from 'node:assert/strict';
import {createHash,createPublicKey,verify} from 'node:crypto';
import {canonical,digest} from '../packages/kratt-core/src/sovereign-cia-trust.mjs';
import {analyze,hash,challenge} from '../packages/kratt-orchestrator/src/omega/relativity/index.mjs';

const [folder,pin,sha]=process.argv.slice(2);
const read=name=>readFileSync(join(folder,name),'utf8');
const key=createPublicKey(read('observer-public.pem'));
assert.equal(key.asymmetricKeyType,'ed25519');
assert.equal(createHash('sha256').update(key.export({format:'der',type:'spki'})).digest('hex'),pin);
assert.match(sha,/^[a-f0-9]{40}$/);
const rows=JSON.parse(read('receipt-replay.json'));
assert.deepEqual(rows.map(r=>r.sequence),[1,2]);
const kind='relativity-receipt-v1';
for(const {body,signature,receiptDigest} of rows){
  assert.equal(body.sourceSha,sha);
  assert.equal(body.tenant,'ci-drc');
  assert.equal(body.schemaVersion,1);
  const signatureBytes=Buffer.from(signature,'base64url');
  assert.equal(signatureBytes.toString('base64url'),signature);
  assert.ok(verify(null,canonical(kind,body),key,signatureBytes));
  assert.equal(digest(kind,{body,signature}),receiptDigest);
}
const [a,b]=rows.map(r=>r.body);
assert.deepEqual([a.phase,b.phase],['evaluation','execution']);
assert.equal(a.payload.binding,b.payload.binding);
assert.equal(a.decisionId,b.decisionId);
assert.equal(a.reportDigest,b.reportDigest);
const fresh=analyze(a.decision,a.authority,{now:a.issuedAt});
const {blocking,findings}=challenge(a.decision,a.authority,a.issuedAt);
assert.equal(blocking,false);
fresh.biasFindings=findings.map(({name,changedDigest,changed,severity})=>({name,changedDigest,changed,severity}));
assert.equal(fresh.admission,'NONE');
assert.equal(hash(fresh),a.reportDigest);
assert.equal(hash(a.report),a.reportDigest);
assert.equal(b.payload.receipt.result.rate,42);
const projection=JSON.parse(read('projection.json'));
assert.ok(verify(null,Buffer.from(JSON.stringify(projection.tuple)),key,Buffer.from(projection.signature,'base64url')));
assert.deepEqual(projection.tuple,['relativity-observation/v1',a.tenant,a.decisionId,'DELIVERED',
  a.expiresAt,fresh.scenarioCoverage.evaluated,hash(rows.map(r=>r.receiptDigest)),'NONE']);
console.log(JSON.stringify({sha,decisionId:a.decisionId,verifiedSignedReceipts:2,scenarios:fresh.scenarios.length,
  result:b.payload.receipt.result,authority:'NONE',historical:true}));
