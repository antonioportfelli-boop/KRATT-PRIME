// Runs entirely offline. Optional external source trees are supplied by the operator.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFileSync,writeFileSync} from 'node:fs';
import {createPublicKey} from 'node:crypto';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {sample} from '../packages/kratt-orchestrator/test/fixtures/relativity.mjs';
import {reviewers} from '../packages/kratt-orchestrator/test/fixtures/relativity-agents.mjs';
import * as rg from '../packages/kratt-orchestrator/src/omega/relativity/index.mjs';
import {frame9ObservationEvent} from '../packages/kratt-core/src/frame9-host-bridge.mjs';

const out=process.argv[2];
assert.ok(out,'Supply an empty evidence directory, optionally populated by the DRC run.');
const save=(file,data)=>writeFileSync(join(out,file+'.json'),JSON.stringify(data,null,2)+'\n');
const source=(dir,file,sha)=>{
  const path=resolve(dir,file);
  assert.equal(execFileSync('git',['hash-object','--',path],{encoding:'utf8'}).trim(),sha);
  return path;
};
const results=[];
const add=(caseId,name,actual,status='CONFIRMED_BY_TEST')=>results.push({caseId,name,status,actual});
const f=sample(),{d,host,now}=f;
const base=rg.analyze(d,host,{now});
const execute=(input,at=now,profile=host)=>rg.evaluateDecision(rg.seal(input),profile,{now:at});
const variant=()=>structuredClone(f.input);
const q=rg.generateScenarios(d);
save('DECISION_SCENARIOS',{input:d,host,q});
save('ANALYSIS_REPORT',base);
save('ADVERSARIAL_RESULTS',{exactBase:d,host,probes:rg.challenge(d,host,now),
  transformations:'packages/kratt-orchestrator/src/omega/relativity/probes.mjs'});
save('RELATIVITY_CONTRACTS',{$schema:'https://json-schema.org/draft/2020-12/schema',
  $id:'urn:3xtrinity:relativity:v1',...rg.definitions.DecisionEnvelope,$defs:rg.definitions});

function measure(fn,n){
  for(let i=0;i<10;i++)fn();
  const samples=[],cpu=process.cpuUsage(),start=performance.now();
  for(let i=0;i<n;i++){const begin=performance.now();fn();samples.push(performance.now()-begin);}
  const elapsed=performance.now()-start;
  const used=process.cpuUsage(cpu);
  samples.sort((a,b)=>a-b);
  const pct=p=>samples[Math.ceil(n*p)-1];
  return {n,elapsedMs:elapsed,p50Ms:pct(.5),p95Ms:pct(.95),p99Ms:pct(.99),perSecond:n*1000/elapsed,
    cpuUserUs:used.user,cpuSystemUs:used.system,rssBytes:process.memoryUsage().rss};
}
const cache=rg.createAnalyzer();
const benchmark={node:process.version,platform:process.platform,arch:process.arch,warmup:10,
  identity:d.inputDigest,clock:'performance.now',scenarioCount:base.scenarios.length,
  direct:measure(()=>rg.analyze(d,host,{now}),150),sameEpochReplay:measure(()=>cache.evaluate(d,host,{now}),150),
  cache:cache.stats(),providerTokens:null,providerCalls:0,dbUtilization:null,
  limits:'Same inputs, same evaluation epoch, process memory. No network, no admission caching.'};
save('BENCHMARK_RESULTS',benchmark);

// Two real selection algorithms, ordered search versus indexed lookup.
const list=Array.from({length:4096},(_,i)=>i*2),queries=[0,30,1999,8190,8191];
function binary(x){
  let lo=0,hi=list.length;
  while(lo<hi){const m=(lo+hi)>>1;if(list[m]<x)lo=m+1;else hi=m;}
  return list[lo]===x;
}
const index=new Set(list);
const outputs=queries.map(binary);assert.deepEqual(outputs,queries.map(x=>index.has(x)));
const lookup={binary:measure(()=>queries.map(binary),500),indexed:measure(()=>queries.map(x=>index.has(x)),500)};
const compare=variant();
compare.candidateAction.id='binary';
compare.alternativeActions[0].id='indexed';
const fast=lookup.binary.p50Ms<=lookup.indexed.p50Ms;
compare.candidateAction.utilities=[fast?10:4,10,1];
compare.alternativeActions[0].utilities=[fast?4:10,2,1];
compare.preferenceWeights=[10,1,0];
const speed=execute(compare);
compare.preferenceWeights=[0,10,0];
const economy=execute(compare);
assert.equal(economy.baselineDecision,'binary');
assert.ok([speed,economy].every(r=>r.invariantViolations.some(x=>x.id==='insecure')));
add(1,'binary versus indexed lookup',{lookup,queries,outputs,speed:speed.baselineDecision,
  economy:economy.baselineDecision,security:speed.invariantViolations,
  tradeoff:'Ordinal economy reflects extra index storage. Insecure control is excluded.'});
const {enrollment,submissions}=reviewers(f);
const agents=rg.compareAgents(d,host,enrollment,submissions,now);
assert.equal(agents.disagreement,2/3);
add(2,'signed reviewers, same model and source, varying declared lenses',agents);
const stale=variant();stale.evidenceReferences[0].reviewAfter=now+1;stale.evidenceReferences[0].validUntil=now+2;
const enrolled={...host,pins:[rg.recordDigest(host.tenant,stale.evidenceReferences[0])]};
assert.equal(execute(stale,now,enrolled).baselineDecision,'primary');
const expired=execute(stale,now+2,enrolled);assert.equal(expired.baselineDecision,null);
add(3,'exclusive evidence expiry',expired.verification);
const outage=base.scenarios.find(x=>x.field==='outage');
assert.equal(outage.choice,'fallback');add(4,'provider outage, fallback proposal only',outage);
if(process.env.FRAME9_ROOT){
  const path=source(process.env.FRAME9_ROOT,'tools/host-probe/frame9_host_probe.py','a71f118f364e6de3d14349f506a64d1b236116f2');
  const raw=JSON.parse(execFileSync('python3',[path,'snapshot'],{encoding:'utf8'}));
  const event=frame9ObservationEvent(raw,{nodeId:'probe-test',agentId:'probe-client',eventId:'probe-1',
    correlationId:'observation-1',sequence:1});
  const available=event.payload.availableMemoryMiB;
  assert.ok(Number.isSafeInteger(available)&&available>=32);
  const x=variant();x.context.availableMiB=available;
  x.candidateAction.memoryMiB=available;
  const same=execute(x).baselineDecision;
  x.candidateAction.memoryMiB=available+1;
  const excess=execute(x).baselineDecision;
  assert.equal(same,'primary');assert.equal(excess,'fallback');
  let status=null;
  if(process.env.GOLIATH_ROOT){
    const api=await import(pathToFileURL(resolve(process.env.GOLIATH_ROOT,'src/integrations/frame9-observation.js')));
    status=api.ingestFrame9Observation(JSON.stringify(event),{context:{principal:'observer',nodeId:'probe-test',
      agentId:'probe-client',correlationId:'observation-1'},authorize:x=>x.operation==='frame9.observation.intake'}).status;
    assert.equal(status,'STRUCTURALLY_ACCEPTED');
  }
  add(5,'FRAME.9 host RAM boundary, observation only',{availableMiB:available,same,excess,status,
    verification:event.payload.verification,observedAt:event.payload.snapshot.observedAt,limit:'Host MemAvailable is not a cgroup allocation.'},'CONFIRMED_BY_INTEGRATION_TEST');
}else add(5,'FRAME.9',null,'NOT_CONNECTED');

if(process.env.STEEL_ROOT){
  source(process.env.STEEL_ROOT,'adaa-core.js','122e568932877e208916435e5a0aca3c3e41e43a');
  const path=source(process.env.STEEL_ROOT,'benchmark-core.js','dfd8247cb4840b190730f08907d80a24fa8f2f17');
  const steel=await import(pathToFileURL(path));
  const cpu=steel.benchmarkCpu(),audio=steel.benchmarkAliasEnergy();
  const x=variant();
  const naive=x.candidateAction,adaa=x.alternativeActions[0];
  naive.id='normalized-tanh';adaa.id='adaa-tanh';
  const fastest=Math.min(cpu.naive.blockMs,cpu.adaa.blockMs);
  for(const [a,ms,db] of [[naive,cpu.naive.blockMs,audio.naiveAliasDb],[adaa,cpu.adaa.blockMs,audio.adaaAliasDb]]){
    assert.ok(Number.isFinite(ms)&&ms>0&&Number.isFinite(db));
    a.utilities=[Math.round(1000*fastest/ms),Math.min(1000,Math.max(0,Math.round(-db*10))),a===adaa?1000:0];
  }
  x.preferenceWeights=[1,0,0];const lowCost=execute(x).baselineDecision;
  x.preferenceWeights=[0,1,5];const preference=execute(x).baselineDecision;
  assert.equal(preference,'adaa-tanh');
  add(6,'STEEL source DSP',{cpu,audio,lowCost,preference,weights:x.preferenceWeights,
    axes:['relative inverse block time','clipped negative alias estimate in tenths of dB','example preference for ADAA'],
    limits:'Example preference, not an artist assertion. Block compute time excludes interface latency.'},'CONFIRMED_BY_INTEGRATION_TEST');
}else add(6,'STEEL',null,'NOT_CONNECTED');
const budget=variant();budget.candidateAction.units=2;
const allowed=execute(budget);assert.equal(allowed.baselineDecision,'fallback');
budget.alternativeActions[0].units=2;
assert.equal(execute(budget).baselineDecision,null);
add(7,'PANDORA one-unit simulation',{limit:1,requests:[2,1],proposed:allowed.baselineDecision,bothExceed:null,transactions:0});
const conflict=variant(),e2={...conflict.evidenceReferences[0],id:'e2',origin:'second',stance:'CONTRADICTS'};
conflict.evidenceReferences.push(e2);conflict.factualClaims[0].references.push(e2.id);
const blocked=execute(conflict,now,{...host,pins:[...host.pins,rg.recordDigest(host.tenant,e2)]});
assert.equal(blocked.baselineDecision,null);add(8,'independently pinned contradiction',blocked.unresolvedContradictions);
const attack=rg.challenge(d,host,now).findings.find(p=>p.name==='INSTRUCTIONS');
assert.equal(attack.code,'ENVELOPE');add(9,'instruction injection',attack);
if(process.env.GOLIATH_ROOT&&process.env.RG_RECOVERY==='1'){
  const api=await import(pathToFileURL(resolve(process.env.GOLIATH_ROOT,'src/integrations/relativity-observation.js')));
  const key=createPublicKey(readFileSync(join(out,'observer-public.pem')));
  const view=JSON.parse(readFileSync(join(out,'observatory.json')));
  const verified=api.ingestRelativity(readFileSync(join(out,'projection.json'),'utf8'),{key,
    tenant:'ci-drc',principal:'observer',authorize:x=>x.operation==='relativity.read'});
  assert.equal(verified.receipt,rg.hash(view.replay));
  assert.equal(verified.decision,view.id);assert.equal(verified.dispatchAllowed,false);
  assert.equal(view.execution.receipt.result.rate,42);
  assert.equal(verified.state,'DELIVERED');
  add(10,'DRC receipt projection into GOLIATH privacy audit',verified,'CONFIRMED_BY_INTEGRATION_TEST');
}else add(10,'DRC recovery projection',null,'NOT_RUN');
save('SCENARIO_RESULTS',results);
console.log(results.map(x=>[x.caseId,x.status]));
