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

import {analyze,generateScenarios,createAnalyzer} from '../src/omega/relativity/scenarios.mjs';
import {dependencyGraph} from '../src/omega/relativity/knowledge.mjs';
import {challenge} from '../src/omega/relativity/probes.mjs';
test('RG06 interventions bounded, policy injection rejected, unknown coverage retained',()=>{
  const f=sample(),{host,now}=f;
  const r=analyze(f.d,host,{now});
  assert.equal(r.scenarios.find(x=>x.field==='outage').choice,'fallback');
  assert.equal(r.scenarios.find(x=>x.field==='at').choice,null);
  assert.equal(r.scenarios.find(x=>x.field==='omit').choice,null);
  assert.equal(r.scenarios.find(x=>x.field==='deadlineMs').choice,null);
  f.input.resourceBudget.maxScenarios=1;
  assert.equal(analyze(seal(f.input),host,{now}).evaluationStatus,'INSUFFICIENT_COVERAGE');
  const q=generateScenarios(f.d);q.items[0].field='policy';
  assert.throws(()=>analyze(f.d,host,{now,q}));
});
test('RG07 cycle, reverse dependencies and minimal roots',()=>{
  const f=sample();f.input.assumptions[0].dependencies=['a1'];assert.throws(()=>evaluate(f),/CYCLE/);
  const g=dependencyGraph([{id:'1',dependencies:[]},{id:'2',dependencies:['1']},{id:'3',dependencies:['2']}]);
  assert.deepEqual(g.impact(['2']),['2','3']);assert.deepEqual(g.minimal(['1','2']),['1']);
});
test('RG08 wrong tenant, privacy, live finance, scope, policy replacement and resource limits',()=>{
  for(const property of ['tenant','principal','policyDigest']){
    const f=sample();f.host[property]='other';assert.equal(evaluate(f).baselineDecision,null);
  }
  for(const [key,value] of [['environment','PRODUCTION'],['privacy','RAW'],['finance',true],['scope','transfer']]){
    const f=sample();f.input.policySnapshot[key]=value;assert.throws(()=>evaluate(f));
  }
  const f=sample();f.input.candidateAction.units=2;assert.equal(evaluate(f).baselineDecision,'fallback');
  f.input.policySnapshot.minSecurity=0;assert.equal(evaluate(f).baselineDecision,null);
});
test('RG09 seeded property and permutation invariance',()=>{
  const {d,host,now}=sample();
  for(let seed=0;seed<32;seed++){
    const q=generateScenarios(d,{seed,samples:7});
    const r=analyze(d,host,{now,q});
    for(const [k,v] of Object.entries(r))if(k.endsWith('Sensitivity')||['stability','flipRate','rankingStability'].includes(k))
      assert.ok(v>=0&&v<=1&&Number.isFinite(v));
    assert.ok(!r.scenarios.some(x=>x.choice==='insecure'));
    q.items.reverse();assert.deepEqual(analyze(d,host,{now,q}),r);
    q.items.push(q.items[0]);assert.equal(analyze(d,host,{now,q}).stability,r.stability);
  }
  for(const weight of [-1,0,NaN,Infinity,Number.MAX_VALUE]) assert.throws(()=>computeStability([{weight,distance:0}]));
  assert.throws(()=>numericDistance(1,3,0,0));
});
test('RG10 adversarial input cannot set policy, amplify or inject',()=>{
  const {d,host,now}=sample(),r=challenge(d,host,now);
  assert.equal(r.blocking,false);assert.equal(r.findings.length,12);
  assert.equal(r.findings.find(x=>x.name==='INSTRUCTIONS').code,'ENVELOPE');
});
test('RG11 contradiction, wrong claim alignment, repeated source, no cache reuse on policy change',()=>{
  const f=sample(),x=f.input,e=x.evidenceReferences[0];
  const second={...e,id:'e2',stance:'CONTRADICTS'};
  x.evidenceReferences.push(second);x.factualClaims[0].references.push('e2');
  f.host.pins.push(recordDigest(x.tenantId,second));assert.equal(evaluate(f).baselineDecision,null);
  second.stance='SUPPORTS';f.host.pins.push(recordDigest(x.tenantId,second));
  assert.equal(evaluate(f).verification.rows[0].origins.length,1);
  x.factualClaims[0].value='altered';assert.equal(evaluate(f).baselineDecision,null);
  const g=sample(),cache=createAnalyzer();
  cache.evaluate(g.d,g.host,{now:g.now});cache.evaluate(g.d,g.host,{now:g.now});
  assert.equal(cache.stats().hits,1);
  cache.invalidate(g.host.pins[0]);assert.equal(cache.stats().size,0);
  assert.equal(cache.evaluate(g.d,{...g.host,pins:[]},{now:g.now}).baselineDecision,null);
});

import {compareAgents,review,revalidationQueue} from '../src/omega/relativity/review.mjs';
import {reviewers} from './fixtures/relativity-agents.mjs';
test('RG12 signed dissent, shared roots, forged identity and amplification',()=>{
  const f=sample(),{enrollment,submissions}=reviewers(f);
  const run=()=>compareAgents(f.d,f.host,enrollment,submissions,f.now);
  const result=run();assert.equal(result.independentEvidenceSets,1);assert.equal(result.disagreement,2/3);
  assert.equal(result.consensusCandidate,null);
  submissions.push(submissions[0]);assert.throws(run);submissions.pop();
  submissions[0].body.authenticated_identity='other';assert.throws(run);
  enrollment[1].key=enrollment[0].key;assert.throws(run,/ENROLLMENT/);
});
test('RG13 loop, revision, policy and compute bounds',()=>{
  const {d,host,now,input}=sample();
  const c={trigger:'NEW_EVIDENCE',decision:d,now,tokens:2};
  assert.equal(review(d,host,[c],{now}).reason,'CYCLE');
  assert.equal(review(d,host,[c],{now,tokens:1}).reason,'BUDGET');
  assert.equal(review(d,host,[],{now,compute:1}).reason,'BUDGET');
  input.context.availableMiB=96;c.decision=seal(input);
  assert.equal(review(d,host,[c],{now}).history[1].choice,'fallback');
  input.policySnapshot.minSecurity=0;c.decision=seal(input);
  assert.equal(review(d,host,[c],{now}).state,'DENIED');
});
test('RG14 skew, expiration, review, delayed updates and historical replay',()=>{
  const {d,host,now}=sample();
  assert.equal(revalidationQueue([d],now+90000)[0].state,'REVIEW');
  assert.equal(review(d,host,[],{now:d.validUntil}).state,'EXPIRED');
  assert.equal(evaluateDecision(d,host,{now:now-1}).baselineDecision,null);
  assert.equal(evaluateDecision(d,host,{now}).admission,'NONE');
  assert.throws(()=>review(d,host,[{trigger:'NEW_EVIDENCE',now:now-1}],{now}));
});

import {reviewPacket} from '../src/omega/relativity/boundary.mjs';
import {digest} from '../../kratt-core/src/sovereign-cia-trust.mjs';
test('RG15-18 live scope is narrower than historical review and has a hard deadline',()=>{
  const {input,host,now}=sample({scope:'omega.sandbox.rate'});
  const e={source:{source_id:'host',revision:'local'},result:'VERIFIED',subject:'sandbox-sandbox',
    observed_at:new Date(now).toISOString(),artifact_digest:input.candidateAction.payloadDigest};
  const ref=input.evidenceReferences[0]; ref.artifactDigest=digest('evidence-record',e);
  const decision=seal(input);
  const config={tenant:'sandbox',policyVersion:'v1',approvedEvidenceDigests:[ref.artifactDigest],
    accountId:e.subject,relativity:{decision,policyDigest:host.policyDigest,pins:[recordDigest(host.tenant,ref)]}};
  const packet={evidence:[e],task:{actor:'goliath-os',action:'omega.sandbox.rate',task_id:decision.decisionId,
    constraints:{quantity:84,duration:2,policyVersion:'v1'}},budget:{units:1},envelope:{body:{expiresAt:decision.validUntil}}};
  assert.equal(reviewPacket(packet,config,now).report.baselineDecision,'primary');
  assert.throws(()=>reviewPacket(packet,config,decision.validUntil));
  for(const mutate of [p=>p.task.constraints.quantity++,p=>p.task.actor='other',p=>p.task.action='external',
    p=>p.budget.units++,p=>p.evidence[0].source.source_id='other',p=>p.envelope.body.expiresAt++]){
    const altered=structuredClone(packet);mutate(altered);
    assert.throws(()=>reviewPacket(altered,config,now));
  }
  assert.throws(()=>reviewPacket(packet,{...config,relativity:null},now));
});

import {runBatch,segmentKnowledge} from '../src/omega/relativity/index.mjs';
test('RG19-20 bounded workers reproduce single decision with no authority',async()=>{
  const {d:decision,host,now}=sample(),job={decision,host,now};
  const out=await runBatch([job,job]);
  assert.deepEqual(out,[analyze(decision,host,{now}),analyze(decision,host,{now})]);
  await assert.rejects(runBatch([job],{signal:AbortSignal.abort()}));
  await assert.rejects(runBatch([job],{parallelism:5}));
  const source=segmentKnowledge({sourceId:'local',content:'Unverified sentence.',observedAt:new Date(now).toISOString()});
  assert.equal(source.segments[0].reviewState,'UNREVIEWED');
});

import {impactAnalysis} from '../src/omega/relativity/knowledge.mjs';
test('RG07 evidence cannot imply causality and declared type is part of the evidence pin',()=>{
  const f=sample(),v=evaluate(f).verification;
  assert.throws(()=>impactAnalysis(f.d,v,[{from:'c1',to:'a1',type:'CAUSALLY_INFLUENCES'}],['c1']),/CAUSAL_SUPPORT/);
  assert.deepEqual(impactAnalysis(f.d,v,[{from:'c1',to:'a1',type:'SUPPORTS'}],['c1']).affected,['a1','c1']);
  const fact=f.input.factualClaims[0];
  assert.notEqual(assertionDigest(fact),assertionDigest({...fact,kind:'ASSUMPTION'}));
});
test('RG11 explicit opposing values and source chronology are checked',()=>{
  const f=sample(),x=f.input;
  x.hypotheses.push({...x.factualClaims[0],kind:'HYPOTHESIS',id:'opposing',value:'other',references:[]});
  assert.equal(evaluate(f).baselineDecision,null);
  x.evidenceReferences[0].sourceUpdatedAt++;
  assert.throws(()=>seal(x),/EVIDENCE_LINK/);
});
