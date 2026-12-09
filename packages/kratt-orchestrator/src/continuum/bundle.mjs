import { buildSourceEvidenceGraph } from '../source-evidence-graph.mjs';
import { projectSourceEvidence } from '../source-evidence-fabric.mjs';
import { requireThat,checkDigest,seal,safeCopy,timeOk,exactKeys } from './contracts.mjs';

const KEYS=['schema','inventory','admission','verification','receipt','fabricEvent','evidenceEvent','graph_digest','scope','contentDigest'];
function projectionOf(bundle,graph){
  return projectSourceEvidence({admission:bundle.admission,verification:bundle.verification,
    graph,occurredAt:bundle.receipt.occurred_at});
}
/** This verifies consistency, not signatures or source authenticity after replay. */
export function validateBundle(value){
  const b=safeCopy(value);
  requireThat(exactKeys(b,KEYS)&&b.schema==='3xt-continuum-bundle/v1'&&
    b.scope==='LOCAL_INTEGRITY_NOT_EXTERNAL_ATTESTATION'&&checkDigest(b),'BUNDLE_DIGEST');
  const graph=buildSourceEvidenceGraph(b.inventory);
  requireThat(graph.contentDigest===b.graph_digest&&b.admission?.decision==='ALLOW_READ_ONLY_EVIDENCE'&&
    b.verification?.verdict==='VERIFIED_PINNED_SNAPSHOT'&&b.verification.failures?.length===0&&
    b.verification.trees?.length===2&&Array.isArray(b.verification.verified_run_ids)&&
    b.verification.verified_run_ids.length>=9&&b.verification.release_authorized===false&&
    b.verification.canonical_promotion_authorized===false&&timeOk(b.receipt?.occurred_at),'BUNDLE_BINDING');
  const expected=projectionOf(b,graph);
  for(const key of ['receipt','fabricEvent','evidenceEvent']){
    requireThat(JSON.stringify(expected[key])===JSON.stringify(b[key]),'BUNDLE_PROJECTION_MISMATCH');
  }
  return b;
}
export function buildBundle(inventory,result){
  requireThat(result?.verdict==='ALLOW_READ_ONLY_EVIDENCE'&&result.execution_authorized===false,'BUNDLE_DENIED');
  return validateBundle(seal({schema:'3xt-continuum-bundle/v1',inventory,
    admission:result.admission,verification:result.verification,receipt:result.receipt,
    fabricEvent:result.fabricEvent,evidenceEvent:result.evidenceEvent,graph_digest:result.graph.contentDigest,
    scope:'LOCAL_INTEGRITY_NOT_EXTERNAL_ATTESTATION'}));
}
