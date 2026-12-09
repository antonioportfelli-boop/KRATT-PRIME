import { snapshotInventory, buildSourceEvidenceGraph } from './source-evidence-graph.mjs';
import { sourceImpact } from './source-evidence-impact.mjs';
import { admitSourceEvidence } from './source-evidence-admission.mjs';
import { projectSourceEvidence } from './source-evidence-fabric.mjs';

/** Compose all five stages without a provider write or execution permission. */
export async function runSourceEvidenceConvergence({inventory,get,selector,now=()=>new Date().toISOString()}={}) {
  try {
    const pinned=snapshotInventory(inventory);
    const graph=buildSourceEvidenceGraph(pinned);
    const impact=selector===undefined?null:sourceImpact(graph,pinned,selector);
    const {admission,verification}=await admitSourceEvidence({inventory:pinned,graph,get});
    const projection=projectSourceEvidence({admission,verification,graph,occurredAt:now()});
    return {schema:'3xt-source-evidence-convergence/v1',verdict:admission.decision,
      graph,impact,admission,verification,...projection,
      diagnostics:{relations:graph.counts.relations,occurrences:graph.counts.occurrences,
        snapshot_verified:admission.decision==='ALLOW_READ_ONLY_EVIDENCE',
        external_authority_connected:false,delivery:'NOT_CONNECTED'},
      execution_authorized:false};
  } catch {
    return {schema:'3xt-source-evidence-convergence/v1',verdict:'DENY',
      reason:'CONVERGENCE_FAILED',execution_authorized:false};
  }
}
