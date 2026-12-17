import { planJackbotWork } from '../jackbot-work-plan.mjs';
import { hash,requireThat,positive,check } from './contracts.mjs';
import { evaluateDecision,rank,compareDecisions,computeStability } from './core.mjs';

const dimensions=['context','preference','temporal','model','assumption','perspective','evidence'];
export const scenarioVersion='bounded-interventions/v1';
const byId=(a,b)=>a.id<b.id?-1:a.id>b.id?1:0;
export function generateScenarios(d,{seed=7,samples=0}={}){
  check(d);
  requireThat(Number.isSafeInteger(seed)&&Number.isInteger(samples)&&samples>=0&&samples<=32,'SAMPLE_BOUND');
  const items=[];
  function add(dimension,field,value,weight=1){
    const intervention={dimension,field,value};
    items.push({...intervention,id:hash(intervention),weight});
  }
  add('preference','weights',[1,1,1]);
  add('preference','weights',[1,8,1]);
  add('preference','weights',[8,1,1]);
  for(const lens of d.perspectives) add('perspective','lens',lens.id);
  for(const a of d.assumptions) add('assumption','invalidate',a.id);
  for(const e of d.evidenceReferences){
    add('evidence','omit',e.id);
    add('temporal','at',e.validUntil);
  }
  add('context','availableMiB',Math.max(0,d.candidateAction.memoryMiB-1));
  add('context','deadlineMs',Math.max(0,d.candidateAction.latencyMs-1));
  add('context','outage',d.candidateAction.provider);
  add('model','algorithm',d.algorithmVersion==='weighted-v1'?'minimax-v1':'weighted-v1');
  let n=seed>>>0;
  function unit(){ n=(Math.imul(1664525,n)+1013904223)>>>0;return n/4294967296; }
  for(let i=0;i<samples;i++) add('preference','weights',[1,2,3].map(()=>1+Math.floor(unit()*100)));
  return {version:scenarioVersion,seed,items:[...new Map(items.map(x=>[x.id,x])).values()].sort(byId)};
}
function intervention(d,s,now){
  const {dimension,field,value:v}=s;
  requireThat(Object.keys(s).length===5&&s.id===hash({dimension,field,value:v})&&
    Number.isFinite(s.weight)&&s.weight>=0&&s.weight<=1e6,'SCENARIO_INPUT');
  switch(dimension+'.'+field){
    case 'context.availableMiB': case 'context.deadlineMs':
      if(Number.isSafeInteger(v)&&v>=0&&v<=d.context[field])return {context:{[field]:v}};
      break;
    case 'context.outage':
      if(d.context.providers.includes(v))return {context:{providers:d.context.providers.filter(p=>p!==v)}};
      break;
    case 'preference.weights': if(positive(v))return {weights:v};break;
    case 'perspective.lens':{
      const lens=d.perspectives.find(x=>x.id===v);
      if(lens)return {lens};break;
    }
    case 'assumption.invalidate': if(d.assumptions.some(a=>a.id===v))return {invalidate:v};break;
    case 'temporal.at': if(Number.isSafeInteger(v)&&v>=now)return {at:v};break;
    case 'evidence.omit': if(d.evidenceReferences.some(e=>e.id===v))return {omit:v};break;
    case 'model.algorithm': if(['weighted-v1','minimax-v1'].includes(v))return {algorithm:v};break;
  }
  requireThat(false,'INTERVENTION_DENIED');
}
export function identifySensitiveDimensions(rows){
  return Object.fromEntries(dimensions.map(dim=>{
    const local=rows.filter(r=>r.dimension===dim&&r.weight>0);
    return [dim+'Sensitivity',computeStability(local).relativity];
  }));
}
export function analyze(d,host,{now=Date.now(),signal,q=generateScenarios(d),deadline=Infinity}={}){
  const start=performance.now();check(d);
  const stop=Math.min(deadline,start+d.resourceBudget.maxMs);
  const base=evaluateDecision(d,host,{now,signal,deadline:stop});
  hash(q);requireThat(Number.isSafeInteger(q.seed),'SEED');
  requireThat(q.version===scenarioVersion&&Array.isArray(q.items)&&q.items.length<=128,'SCENARIO_SET');
  const unique=new Map();
  for(const s of q.items){
    const change=intervention(d,s,now);
    if(unique.has(s.id))requireThat(unique.get(s.id).s.weight===s.weight,'DUPLICATE_WEIGHT');
    unique.set(s.id,{s,change});
  }
  // Sample the first of each dimension before spending the remaining budget.
  const ordered=[...unique.values()].sort((a,b)=>byId(a.s,b.s));
  const first=dimensions.map(dim=>ordered.find(x=>x.s.dimension===dim)).filter(Boolean);
  const selected=[...new Set([...first,...ordered])].slice(0,d.resourceBudget.maxScenarios);
  const plan=planJackbotWork({capacity:{slots:1,cpuUnits:1,memoryMiB:64},
    tasks:selected.map(({s})=>({id:s.id,durationMs:1}))});
  const rows=[];
  for(const {s,change} of selected){
    requireThat(!signal?.aborted,'CANCELLED');requireThat(performance.now()<stop,'DEADLINE');
    const at=change.at??now;
    const {choice,ranking,excluded}=rank(d,host,at,change);
    const result={...s,choice,at,ranking:ranking.map(r=>r.id),excluded,
      distance:compareDecisions(base.baselineDecision,choice)};
    rows.push({...result,receipt:hash({decision:d.inputDigest,version:q.version,result})});
  }
  requireThat(performance.now()<stop,'DEADLINE');
  const complete=rows.length===unique.size&&rows.length>0;
  const counts=rows.filter(x=>x.distance).length;
  const hasWeight=rows.some(r=>r.weight>0);
  requireThat(!complete||hasWeight,'DENOMINATOR');
  return {...base,...identifySensitiveDimensions(rows),...computeStability(hasWeight?rows:[]),
    flipRate:rows.length?counts/rows.length:null,rankingStability:rows.length?
      rows.filter(r=>hash(r.ranking)===hash(base.evaluatedAlternatives.map(x=>x.id))).length/rows.length:null,
    scenarioCoverage:{version:q.version,seed:q.seed,planned:unique.size,evaluated:rows.length,
      fraction:unique.size?rows.length/unique.size:null,duplicates:q.items.length-unique.size,scheduler:plan.schema},
    scenarios:rows,scenarioReceiptReferences:rows.map(r=>r.receipt),
    evaluationStatus:complete?base.evaluationStatus:'INSUFFICIENT_COVERAGE'};
}

// Only analysis results. No authorizations, keys, or execution receipts are cached.
export function createAnalyzer(){
  const entries=new Map();
  let hits=0,misses=0;
  return {
    evaluate(d,host,options){
      const {now,q}=options;
      requireThat(Number.isSafeInteger(now)&&!options.signal?.aborted,'CLOCK_OR_CANCEL');
      requireThat(performance.now()<(options.deadline??Infinity),'DEADLINE');
      const key=hash([hash(d),hash(host),hash(q??null),now]);
      if(entries.has(key)){hits++;return structuredClone(entries.get(key).result);}
      misses++;
      const result=analyze(d,host,options);
      if(entries.size>=32) entries.delete(entries.keys().next().value);
      entries.set(key,{result:structuredClone(result),refs:[d.inputDigest,...host.pins]});
      return result;
    },
    invalidate(ref){for(const [key,item] of entries) if(item.refs.includes(ref))entries.delete(key);},
    stats:()=>({hits,misses,size:entries.size})
  };
}
