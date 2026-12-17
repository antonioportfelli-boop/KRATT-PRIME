import test from 'node:test';
import assert from 'node:assert/strict';
import {reconcileEngineeringEvidence as reconcile} from '../src/sovereign-engineering-reconciliation.mjs';
const head='a'.repeat(40),other='b'.repeat(40);
const pin={provider:'github',repositoryId:'1440426380',repositoryPath:'antonioportfelli-boop/KRATT-PRIME',ref:'refs/heads/main',sourceCommit:head};
const job={provider:'github',repositoryId:pin.repositoryId,checkedOutCommit:head,gate:'unit',status:'success',passedCount:2,failedCount:0,skippedCount:0,testCount:2};
const fixture=()=>({expected:[{...pin}],observed:[{...pin}],edges:{'01':['02']},phases:['02','01'],candidate:{provider:pin.provider,repositoryId:pin.repositoryId,sourceCommit:head},jobs:[{...job}],required:['unit']});
function blocked(change,reason){
 const f=fixture();change(f);const r=reconcile(f);
 assert.equal(r.status,'BLOCKED');assert.equal(r.admission,'DENY');assert.equal(r.productionAdmission,'DENY');assert.equal(r.providerAuthenticated,false);
 if(reason)assert.equal(r.reason,reason);return r;
}
test('matches pinned records and deterministic dependency order without granting authority',()=>{
 const r=reconcile(fixture());assert.deepEqual(r,{status:'RECORDS_MATCH',repositoryCount:1,order:['01','02'],missing:[],scope:'CAPTURED_RECORDS_ONLY',admission:'DENY',productionAdmission:'DENY',providerAuthenticated:false});
 assert.ok(Object.isFrozen(r));assert.ok(Object.isFrozen(r.order));
});
test('rejects changed source commit even when syntactically valid',()=>blocked(f=>f.observed[0].sourceCommit=other,'SOURCE_COMMIT_MISMATCH'));
test('rejects empty pin set',()=>blocked(f=>{f.expected=[];f.observed=[];},'INVALID_SOURCE_SET'));
test('rejects repository id collision',()=>blocked(f=>f.observed.push({...pin}),'REPOSITORY_ID_AMBIGUOUS'));
test('rejects mismatched provider identity',()=>blocked(f=>f.observed[0].provider='gitlab','REPOSITORY_SET_MISMATCH'));
test('rejects substituted repository path',()=>blocked(f=>f.observed[0].repositoryPath='other/repo','REPOSITORY_PATH_OR_REF_MISMATCH'));
test('rejects ref substitution',()=>blocked(f=>f.observed[0].ref='refs/heads/other','REPOSITORY_PATH_OR_REF_MISMATCH'));
test('rejects traversal in refs',()=>blocked(f=>f.expected[0].ref='refs/heads/../main','INVALID_SOURCE_PIN'));
test('rejects an unpinned candidate',()=>blocked(f=>f.candidate.sourceCommit=other,'CANDIDATE_NOT_PINNED'));
test('rejects dependency cycles',()=>blocked(f=>f.edges['02']=['01'],'DEPENDENCY_CYCLE'));
test('rejects unknown phase',()=>blocked(f=>f.edges['01']=['03'],'INVALID_EDGE'));
test('rejects duplicate edge',()=>blocked(f=>f.edges['01']=['02','02'],'INVALID_EDGE'));
test('rejects duplicate phase',()=>blocked(f=>f.phases.push('01'),'INVALID_PHASE_GRAPH'));
test('does not count synthetic merge-ref results',()=>assert.deepEqual(blocked(f=>f.jobs[0].checkedOutCommit=other).missing,['unit']));
test('does not count other provider with same repository id',()=>assert.deepEqual(blocked(f=>f.jobs[0].provider='gitlab').missing,['unit']));
test('rejects ambiguous exact-commit retries',()=>blocked(f=>f.jobs.push({...job,status:'failure'}),'AMBIGUOUS_GATE'));
test('rejects zero passing test count',()=>blocked(f=>Object.assign(f.jobs[0],{passedCount:0,testCount:0}),'INVALID_SUCCESS_COUNTS'));
test('rejects skipped tests in a successful job',()=>blocked(f=>Object.assign(f.jobs[0],{skippedCount:1,testCount:3}),'INVALID_SUCCESS_COUNTS'));
test('rejects boolean test counts',()=>blocked(f=>f.jobs[0].passedCount=true,'INVALID_JOB_RECORD'));
test('rejects inconsistent test totals',()=>blocked(f=>f.jobs[0].testCount=3,'INVALID_JOB_RECORD'));
test('blocks failed or missing gates',()=>{
 assert.deepEqual(blocked(f=>f.jobs[0].status='failure').missing,['unit']);
 assert.deepEqual(blocked(f=>f.required.push('integration')).missing,['integration']);
});
test('rejects an empty or duplicate required gate list',()=>{
 blocked(f=>f.required=[],'INVALID_EVIDENCE_REQUEST');blocked(f=>f.required.push('unit'),'INVALID_EVIDENCE_REQUEST');
});
test('rejects extra input fields and null',()=>{
 blocked(f=>f.admission='ALLOW','INVALID_REQUEST');
 assert.equal(reconcile(null).status,'BLOCKED');
});
