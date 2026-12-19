import test from 'node:test';
import assert from 'node:assert/strict';
import { makeFixture } from './integration/candidate-fixture.mjs';
import { digest } from '../../kratt-core/src/sovereign-cia-trust.mjs';
import { createCandidateAdmission } from '../src/omega/candidate-admission.mjs';
import { buildCandidateTrustTuple,verifyCandidateTrustTuple } from '../src/omega/candidate-evidence.mjs';
import { verifyModuleConformance,verifyExportSurface,singleModuleArchive,measure } from '../src/omega/candidate-observation.mjs';

test('G004-INV-03 exact case identities even with equal pass counts',()=>{
  const ids = ['audit','contract','replay'];
  const check = cases=>verifyModuleConformance(ids,{artifactDigest:'a',cases},{caseId:'contract'},'a');
  const pass = ids.map(id=>({id,outcome:'PASS'}));
  assert.deepEqual(check(pass),ids);
  for (const id of ['other','audit','contract']) assert.throws(()=>check([...pass.slice(0,2),{id,outcome:'PASS'}]));
  assert.throws(()=>check(pass.slice(1)));
  for (const outcome of ['SKIPPED','CANCELLED','FAIL']) assert.throws(()=>check([{id:'audit',outcome},...pass.slice(1)]));
});

test('G004-INV-04 closed export grammar rejects ambiguous modules even with matching byte hashes',()=>{
  const contract={format:'esm-const-safe-int',path:'source.mjs',name:'value',version:1,resolution:'direct-file',
    interfaceDigest:digest('interface',{}),caseId:'contract'};
  function check(source,change={},trailer=false) {
    const output=Buffer.from(source), archive=singleModuleArchive(contract.path,output);
    return verifyExportSurface({moduleRelativePath:contract.path,exportName:'value',
      contractDigest:contract.interfaceDigest,moduleSourceDigest:measure(output)}, {...contract,...change},
    output,trailer?Buffer.concat([archive,Buffer.alloc(1)]):archive);
  }
  const good='export const value = 42;';
  assert.equal(check(good),'STRUCTURAL_EXPORT_VERIFIED');
  for(const change of [{format:'cjs'},{resolution:'package'},{name:'other'},{version:2},{verified:true}])
    assert.throws(()=>check(good,change));
  for(const source of ['export * from "untrusted";','export const hidden = 42;',good+'process.exit();',
    'module.exports = 42;','export const value = 42n;','export const value = f();'])
    assert.throws(()=>check(source));
  assert.throws(()=>check(good,{},true));
});

test('G004-INV-01/02 independently observed job output, worker identities and byte measurements are mandatory',async t=>{
  const f=await makeFixture(t,['source','build','test','export']);
  const api=createCandidateAdmission(f.host);
  const e=f.data.independent;
  assert.equal((await api.verify(f.candidate)).status,'CANDIDATE_VALID');
  for (const key of Object.keys(e.observation)) {
    const clone=structuredClone(e);
    clone.observation[key]=Buffer.from('changed');
    f.host.readIndependentEvidence=async()=>clone;
    assert.equal((await api.verify(f.candidate)).status,'DENY',key);
  }
  for(const change of [{job:undefined},{job:e.test},{build:e.test},{test:e.build},{job:{...e.job,signature:'x'}}]) {
    f.host.readIndependentEvidence=async()=>({...e,...change});
    assert.equal((await api.verify(f.candidate)).status,'DENY');
  }
  f.host.readIndependentEvidence=async()=>e;
  assert.equal((await api.verify({...f.candidate,trust:f.host.trust})).status,'DENY');
  const tree = f.data.responses.find(([k])=>k.includes('/git/trees/'+f.data.p.sourceTree))[1];
  tree.truncated=true;
  assert.equal((await api.verify(f.candidate)).status,'DENY');
  delete tree.truncated;
  assert.equal((await api.verify(f.candidate)).status,'DENY');
});

test('G004-INV-05 every resolved tuple field is immutable and reverified',async t=>{
  const {candidate,host}=await makeFixture(t);
  const record=await buildCandidateTrustTuple(candidate,host);
  assert.ok(Object.isFrozen(record.tuple) && await verifyCandidateTrustTuple(record,candidate,host));
  assert.equal(record.tuple.archiveScope,'WORKFLOW_RUN_ARCHIVE');
  for(const key of Object.keys(record.tuple)) {
    const tuple={...record.tuple,[key]:'changed'};
    assert.equal(await verifyCandidateTrustTuple({tuple,tupleDigest:record.tupleDigest},candidate,host),false,key);
    assert.equal(await verifyCandidateTrustTuple({tuple,tupleDigest:digest('candidate-trust-tuple-v1',tuple)},candidate,host),false,key);
  }
  host.readIndependentEvidence=async()=>({});
  assert.equal(await verifyCandidateTrustTuple(record,candidate,host),false);
});
