import { verify } from 'node:crypto';
import { AgentRegistry } from '../../../../kratt-core/src/agent-registry.mjs';
import { canonical,exact,isId } from '../../../../kratt-core/src/sovereign-cia-trust.mjs';
import { check,hash,requireThat,unique,claims } from './contracts.mjs';
import { rank,evaluateDecision } from './core.mjs';
import { temporalIndex } from './knowledge.mjs';

const voteFields='agent_id authenticated_identity model_identity capability_scope decision claim_references evidence_references assumptions perspective uncertainty execution_request created_at decisionDigest tenant'.split(' ');
export const cohort=n=>Number.isInteger(n)&&n>0&&n<=150?(n<=50?'FORGE':n<=100?'SERPENT':'CITADEL'):null;
export function compareAgents(d,host,enrollment,submissions,now){
  check(d);
  requireThat(Number.isSafeInteger(now)&&submissions.length>0&&submissions.length<=150&&enrollment.length<=150,'AGENT_LIMIT');
  const registry=new AgentRegistry(),seen=new Set(),ids=new Set(),keys=new Set();
  registry.registerTool({name:'review',requiredScopes:['decide']});
  for(const member of enrollment){
    const key=member.key.export({format:'der',type:'spki'}).toString('base64');
    requireThat(isId(member.identity)&&!ids.has(member.identity)&&!keys.has(key)&&member.tenant===d.tenantId&&
      member.key.asymmetricKeyType==='ed25519'&&member.key.type==='public'&&isId(member.model)&&
      /^\d{3}$/.test(member.id)&&cohort(Number(member.id))&&registry.registerAgent({id:member.id,
        scopes:member.scopes,status:member.status}).ok,'DUPLICATE_OR_INVALID_ENROLLMENT');
    ids.add(member.identity);keys.add(key);
  }
  const votes=submissions.map(s=>{
    hash(s);
    requireThat(exact(s,['body','signature'])&&exact(s.body,voteFields),'AGENT_FIELDS');
    const v=s.body,m=enrollment.find(x=>x.id===v.agent_id);
    requireThat(m&&!seen.has(m.id)&&m.identity===v.authenticated_identity&&m.model===v.model_identity&&
      m.tenant===v.tenant&&v.decisionDigest===d.inputDigest&&v.execution_request===false&&
      v.capability_scope===d.policySnapshot.scope&&registry.authorize(m.id,'review',v.capability_scope).allowed&&
      Number.isSafeInteger(v.created_at)&&d.createdAt<=v.created_at&&v.created_at<=now&&now-v.created_at<60000&&
      now<temporalIndex(d).validUntil&&typeof s.signature==='string'&&/^[\w-]{86}$/.test(s.signature)&&
      verify(null,canonical('agent-decision',v),m.key,Buffer.from(s.signature,'base64url')),'UNTRUSTED_VOTE');
    seen.add(m.id);
    const lens=d.perspectives.find(x=>x.id===v.perspective);
    requireThat(lens&&hash(v.uncertainty)===hash(d.uncertainty)&&
      hash(v.claim_references)===hash(claims(d).map(x=>x.id))&&
      hash(v.assumptions)===hash(d.assumptions.map(x=>x.id))&&
      hash(v.evidence_references)===hash(d.evidenceReferences.map(x=>x.id))&&
      v.decision!==null&&rank(d,host,now,{lens}).choice===v.decision,'UNREPRODUCIBLE_VOTE');
    return {id:m.id,group:cohort(Number(m.id)),decision:v.decision,lens:lens.id,model:m.model,
      origins:[...new Set(d.evidenceReferences.map(e=>e.origin))]};
  });
  const matrix=[];
  for(const [i,a] of votes.entries())for(const b of votes.slice(i+1)){
    const shared=a.origins.filter(x=>b.origins.includes(x));
    matrix.push({pair:[a.id,b.id],shared,sameModel:a.model===b.model,difference:Number(a.decision!==b.decision),
      controlledChange:a.lens===b.lens?null:'PERSPECTIVE'});
  }
  const outcomes=[...new Set(votes.map(v=>v.decision))];
  // Every submission in this protocol reviews the same evidence set.
  return {votes,matrix,disagreement:matrix.length?matrix.reduce((s,x)=>s+x.difference,0)/matrix.length:null,
    independentEvidenceSets:1,consensusCandidate:outcomes.length===1?outcomes[0]:null,
    minorityReport:outcomes.length>1?votes:[],authority:'NONE'};
}
export const triggers='NEW_EVIDENCE EVIDENCE_EXPIRED ASSUMPTION_INVALIDATED CONTEXT_CHANGED POLICY_CHANGED CONTRADICTION_DISCOVERED AGENT_DISAGREEMENT EXECUTION_FAILED'.split(' ');
export function review(initial,host,changes,{now,depth=4,maxEvaluations=5,tokens=16384,compute=64,deadline=performance.now()+1000}){
  check(initial);
  requireThat([depth,maxEvaluations,tokens,compute,now].every(n=>Number.isSafeInteger(n)&&n>=0)&&
    Number.isFinite(deadline)&&Array.isArray(changes)&&changes.length<=16,'REVIEW_LIMIT');
  const history=[],seen=new Set();
  let d=initial,clock=now;
  const end=(state,reason)=>({state,reason,history,authority:'NONE',humanReview:state==='ABSTAINED'});
  for(let i=0;i<=changes.length;i++){
    if(i){
      const change=changes[i-1];
      requireThat(triggers.includes(change.trigger)&&Number.isSafeInteger(change.now)&&change.now>=clock,'TRIGGER_OR_CLOCK');
      if(change.trigger==='POLICY_CHANGED')return end('DENIED','NEW_INDEPENDENT_POLICY_REQUIRED');
      const next=check(change.decision);
      if(next.tenantId!==initial.tenantId||next.taskId!==initial.taskId||next.principalId!==initial.principalId||
        hash(next.policySnapshot)!==hash(initial.policySnapshot)||next.createdAt<d.createdAt)return end('DENIED','REVIEW_SCOPE');
      if(!Number.isSafeInteger(change.tokens)||change.tokens<0)return end('DENIED','TOKEN_METER');
      tokens-=change.tokens;d=next;clock=change.now;
    }
    compute-=d.perspectives.length+1;
    if(i>Math.min(depth,8)||i>=maxEvaluations||tokens<0||compute<0||performance.now()>=deadline)return end('ABSTAINED','BUDGET');
    const key=hash([d.inputDigest,clock]);
    if(seen.has(key))return end('ABSTAINED','CYCLE');
    seen.add(key);
    let r;
    try{r=evaluateDecision(d,host,{now:clock,deadline});}catch(err){
      if(err.code==='DEADLINE')return end('ABSTAINED','BUDGET');
      throw err;
    }
    const state=clock>=temporalIndex(d).validUntil?'EXPIRED':r.baselineDecision===null?'DENIED':'VERIFICATION_PENDING';
    history.push({id:d.decisionId,trigger:i?changes[i-1].trigger:null,clock,choice:r.baselineDecision,
      transitions:[...(i?['CHALLENGED','REVISED']:['PROPOSED']),'EVALUATING',state,...(i<changes.length?['SUPERSEDED']:[])],
      report:hash(r)});
    if(i===changes.length)return end(state,'END_OF_INPUT');
  }
}
export function revalidationQueue(decisions,now){
  requireThat(decisions.length<=256&&Number.isSafeInteger(now),'SCHEDULER_LIMIT');
  return decisions.map(d=>{const t=temporalIndex(check(d));return {id:d.decisionId,at:t.reviewAfter,
    state:now<t.validFrom?'NOT_YET_VALID':now>=t.validUntil?'EXPIRED':now>=t.reviewAfter?'REVIEW':'CURRENT'};})
    .sort((a,b)=>a.at-b.at);
}
