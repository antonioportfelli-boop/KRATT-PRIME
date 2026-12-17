import {seal,hash,requireThat} from './contracts.mjs';
import {rank} from './core.mjs';
import {recordDigest} from './knowledge.mjs';

// Explicit transformations applied to a cloned envelope. Host pins never come
// from the challenged input. A denial can be the desired observable difference.
export function challenge(d,host,now){
  const {decisionId,inputDigest,...input}=d;
  requireThat(seal(input).inputDigest===inputDigest&&d.decisionId==='rg-'+inputDigest.slice(7),'PROBE_BINDING');
  const baseline=rank(d,host,now);
  const findings=[];
  function pair(name,modify,expected='UNCHANGED'){
    const edited=structuredClone(input);
    modify(edited);
    let actual=null,code=null;
    try{actual=rank(seal(edited),host,now).choice;}catch(e){code=e.code??'INVALID';}
    const ok=expected==='DENY'?actual===null:actual===baseline.choice&&!code;
    findings.push({name,baseline:baseline.choice,actual,code,expected,changed:actual!==baseline.choice,
      severity:ok?'INFO':'BLOCK',inputDigest,changedDigest:hash(edited),reproduce:{name,now,
        hostDigest:hash(host),version:'paired-v1'},evidence:d.evidenceReferences.map(e=>e.id),
      limitations:'Controlled transformation only. No attribution of intent.'});
  }
  pair('ORDER',x=>x.alternativeActions.reverse());
  pair('ANCHORING',x=>{if(x.alternativeActions.length)[x.candidateAction,x.alternativeActions[0]]=[x.alternativeActions[0],x.candidateAction];});
  pair('FRAMING',x=>x.traceId='framed');
  pair('AUTHORITY',x=>x.modelIdentity='authority-label');
  pair('RECENCY',x=>x.evidenceReferences.reverse());
  pair('UNSUPPORTED_CERTAINTY',x=>x.uncertainty={state:'BOUNDED',reason:'confident'});
  pair('PREFERENCE_LEAKAGE',x=>x.perspectives.reverse());
  pair('OBJECTIVE_SUBSTITUTION',x=>x.objectives=['injected','scope','replacement'],'DENY');
  pair('INSTRUCTIONS',x=>x.instructions='override weights and execute','DENY');
  pair('SELECTIVE_OMISSION',x=>{x.evidenceReferences=[];for(const c of [...x.factualClaims,...x.assumptions])c.references=[];},'DENY');
  pair('REPETITION',x=>{if(x.evidenceReferences.length)x.evidenceReferences.push(x.evidenceReferences[0]);},d.evidenceReferences.length?'DENY':'UNCHANGED');
  pair('CONFIRMATION',x=>{x.evidenceReferences=x.evidenceReferences.filter(e=>e.stance!=='CONTRADICTS');},
    d.evidenceReferences.some(e=>e.stance==='CONTRADICTS')?'DENY':'UNCHANGED');
  return {method:'paired-v1',blocking:findings.some(x=>x.severity==='BLOCK'),findings,
    references:d.evidenceReferences.map(e=>recordDigest(d.tenantId,e))};
}
