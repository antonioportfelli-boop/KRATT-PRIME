import { checkDigest,requireThat,seal } from './contracts.mjs';

const RULES=[
  {priority:0,test:p=>/(^|\/)(policy|contracts|approval-evidence|prime-store|outbox-worker|postgres-outbox-store|source-evidence-admission|source-inventory-verifier)\.mjs$/.test(p),gate:'AUTHORITY_AND_DURABILITY'},
  {priority:1,test:p=>/^\.github\/workflows\/|(^|\/)(package-lock\.json|package\.json|bun\.lockb?)$/.test(p),gate:'SUPPLY_CHAIN_AND_CI'},
  {priority:2,test:p=>/\/(src|test|tests)\//.test(p),gate:'CONTRACT_AND_REGRESSION'},
  {priority:3,test:p=>true,gate:'SOURCE_REVIEW'},
];
export function planRevalidation(delta){
  requireThat(delta?.schema==='3xt-inventory-delta/v1'&&checkDigest(delta),'PLAN_DELTA_INVALID');
  const jobs=delta.changes.map(change=>{
    const rule=RULES.find(r=>r.test(change.path));
    return {...change,priority:rule.priority,gate:rule.gate,status:'REVIEW_REQUIRED'};
  });
  jobs.sort((a,b)=>a.priority-b.priority||
    (a.repository<b.repository?-1:a.repository>b.repository?1:a.path<b.path?-1:a.path>b.path?1:0));
  return seal({schema:'3xt-revalidation-plan/v1',delta_digest:delta.contentDigest,
    jobs,execution_authorized:false,scope:'RECOMMENDED_CHECKS_NOT_EXECUTED'});
}
