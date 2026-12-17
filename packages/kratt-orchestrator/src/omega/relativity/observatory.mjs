import { sign } from 'node:crypto';
import { requireThat,hash } from './contracts.mjs';
import { readReceipts } from './ledger.mjs';

// Read-only, host-authorized query. No credential or raw evidence returned.
export async function observeDecision(pool,scope,id){
  requireThat(scope.authorize?.({principal:scope.principal,tenant:scope.tenant,
    operation:'relativity.read',id})===true,'READ_DENIED');
  const rows=(await readReceipts(pool,scope)).filter(r=>r.body.decisionId===id);
  const evaluation=rows.find(r=>r.body.phase==='evaluation')?.body;
  requireThat(evaluation,'MISSING_DECISION');
  const execution=rows.find(r=>r.body.phase==='execution')?.body;
  const {report:r,decision:d}=evaluation;
  return {schema:'relativity-observation/v1',tenant:scope.tenant,id,
    decisionAtlas:{choice:r.baselineDecision,admissible:r.evaluatedAlternatives,excluded:r.invariantViolations},
    context:d.context,perspectives:r.matrix,counterfactuals:r.scenarios,assumptions:d.assumptions,
    contradictions:r.unresolvedContradictions,agentDisagreement:null,provenance:r.verification,
    statistical:{stability:r.stability,coverage:r.scenarioCoverage},admissionReceipt:evaluation.payload.grantDigest,
    temporal:r.validityConditions,replay:rows.map(row=>row.receiptDigest),resourceLimit:d.resourceBudget.units,
    execution:execution?.payload??null,health:execution?'DELIVERED':'EXECUTION_UNKNOWN',authority:'NONE'};
}
export function signedProjection(view,key){
  requireThat(key?.type==='private'&&key.asymmetricKeyType==='ed25519','SIGNER');
  const tuple=[view.schema,view.tenant,view.id,view.health,view.temporal.validUntil,
    view.statistical.coverage.evaluated,hash(view.replay),view.authority];
  const signature=sign(null,Buffer.from(JSON.stringify(tuple)),key).toString('base64url');
  return JSON.stringify({tuple,signature});
}
