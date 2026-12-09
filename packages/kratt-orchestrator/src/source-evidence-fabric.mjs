import { attachEvidenceCardDigest, verifyEvidenceCardDigest } from '../../kratt-core/src/evidence-integrity.mjs';
import { FABRIC_EVENT_SCHEMA, validateFabricEvent } from '../../kratt-core/src/fabric-event.mjs';
import { EVIDENCE_LEDGER_SCHEMA, validateEvidenceEvent } from '../../kratt-core/src/evidence-ledger.mjs';

const deny = () => { throw new Error('FABRIC_EVIDENCE_INVALID'); };

/** Projection only: existing Fabric and evidence ledger contracts, no transport or write. */
export function projectSourceEvidence({admission,verification,graph,occurredAt}={}) {
  if(!['DENY','ALLOW_READ_ONLY_EVIDENCE'].includes(admission?.decision)||
     admission.execution_authorized!==false||admission.release_authorized!==false||
     admission.canonical_promotion_authorized!==false||
     !verifyEvidenceCardDigest(graph).ok) deny();
  const allowed=admission.decision==='ALLOW_READ_ONLY_EVIDENCE';
  if(allowed&&(verification?.verdict!=='VERIFIED_PINNED_SNAPSHOT'||
     verification.inventory_sha256!==graph.inventory_sha256||
     admission.graph_digest!==graph.contentDigest)) deny();
  const card=attachEvidenceCardDigest({
    schema:'3xt-source-evidence-receipt/v1',occurred_at:occurredAt,
    decision:admission.decision,reason:admission.reason,
    inventory_sha256:graph.inventory_sha256,graph_digest:graph.contentDigest,
    counts:graph.counts, verified_runs:verification?.verified_run_ids?.length??0,
    execution_authorized:false,release_authorized:false,canonical_promotion_authorized:false,
  });
  const id='source-evidence:'+card.contentDigest.slice(7);
  const event=validateFabricEvent({
    schema_version:FABRIC_EVENT_SCHEMA,event_id:id,event_type:'source.evidence.checked',
    source:{node_id:'kratt-prime',agent_id:'wp06',component:'source-evidence-fabric'},
    occurred_at:occurredAt,correlation_id:id,causation_id:null,sequence:1,
    payload:{receipt_digest:card.contentDigest,graph_digest:card.graph_digest,decision:card.decision,
      relations:card.counts.relations,execution_authorized:false},
  });
  const ledger=validateEvidenceEvent({
    schemaVersion:EVIDENCE_LEDGER_SCHEMA,eventId:id,eventType:'source.evidence.checked',
    actorId:'wp06',occurredAt,subject:'source-inventory',decision:allowed?'VERIFIED':'BLOCKED',
    sourceRef:{provider:'github',resource:'kratt-prime-source-inventory',revision:null},
    artifactDigest:card.contentDigest,metadata:{graphDigest:card.graph_digest,relations:card.counts.relations},
  });
  if(!event.ok||!ledger.ok) deny();
  return {receipt:card,fabricEvent:event.value,evidenceEvent:ledger.value};
}
