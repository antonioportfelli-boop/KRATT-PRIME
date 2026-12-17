import test from 'node:test';
import assert from 'node:assert/strict';
import {sample} from './fixtures/relativity.mjs';
import {seal,hash,parseEnvelope} from '../src/omega/relativity/contracts.mjs';
import {contextTransition,recordDigest,assertionDigest} from '../src/omega/relativity/knowledge.mjs';
import {evaluateDecision,numericDistance,computeStability} from '../src/omega/relativity/core.mjs';
import {canonicalizeRequest} from '../../kratt-core/src/canonical-request.mjs';

const evaluate=(f,now=f.now)=>evaluateDecision(seal(f.input),f.host,{now});
test('RG01 missing support, unknown and assumption propagation',()=>{
  const f=sample(), x=f.input;
  assert.equal(evaluate(f).verification.verified,true);
  x.factualClaims[0].dependencies=['a1'];
  assert.equal(evaluate(f).baselineDecision,null);
  x.assumptions[0].kind='OBSERVED_FACT'; assert.throws(()=>seal(x),/CLAIM_KIND/);
  x.assumptions=[];x.unresolvedUnknowns=[{...x.factualClaims[0],id:'a1',kind:'UNKNOWN',references:[],dependencies:[]}];
  assert.equal(evaluate(f).verification.verified,false);
});
test('RG02 canonical binding, cancellation, deadlines and malformed input',()=>{
  const {d,host,now}=sample();
  assert.deepEqual(parseEnvelope(canonicalizeRequest(d).text),d);
  for(const raw of ['{','{}','{"a":0,"a":1}'," ".repeat(65537)])assert.throws(()=>parseEnvelope(raw));
  assert.throws(()=>evaluateDecision(d,host,{now,signal:AbortSignal.abort()}),/CANCELLED/);
  assert.throws(()=>evaluateDecision(d,host,{now,deadline:0}),/DEADLINE/);
  assert.throws(()=>evaluateDecision({...d,tenantId:'other'},host,{now}),/DIGEST/);
});
test('RG03 hardware boundary excludes primary and insufficient memory abstains',()=>{
  const f=sample(),ctx=f.input.context;
  assert.equal(evaluate(f).baselineDecision,'primary');
  ctx.availableMiB=255;assert.equal(evaluate(f).baselineDecision,'fallback');
  assert.deepEqual(contextTransition(ctx,{...ctx,availableMiB:31}).changed,['availableMiB']);
  ctx.availableMiB=31;assert.equal(evaluate(f).baselineDecision,null);
});
test('RG04 shared evidence, independent lenses and hard security',()=>{
  const r=evaluate(sample());
  assert.equal(r.matrix.length,10);
  assert.ok(r.matrix.some(x=>x.conflict));
  assert.ok(r.matrix.every(x=>x.choice!=='insecure'));assert.equal(r.admission,'NONE');
});
test('RG05 preference conflict, absent and invalid weights',()=>{
  const f=sample();
  f.input.preferenceWeights=[0,1,0];assert.equal(evaluate(f).baselineDecision,'fallback');
  f.input.preferenceWeights=null;assert.equal(evaluate(f).subjectivity.fallback,'EQUAL');
  for(const w of [[0,0,0],[1,-1,2],[Infinity,0,1],[1,0,NaN],[Number.MAX_VALUE,1,1]]){
    f.input.preferenceWeights=w;assert.throws(()=>evaluate(f));
  }
  assert.equal(numericDistance(2,3,4,1),0);
  assert.equal(computeStability([]).stability,null);
});
