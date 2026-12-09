import { verifySourceInventory } from './source-inventory-verifier.mjs';
import { snapshotInventory, inventoryDigest, MIN_RELATIONS } from './source-evidence-graph.mjs';
import { verifyEvidenceCardDigest } from '../../kratt-core/src/evidence-integrity.mjs';
import { validateSourceGraph } from './source-evidence-impact.mjs';

const deny = reason => ({decision:'DENY',reason,scope:'READ_ONLY_EVIDENCE',
  execution_authorized:false,release_authorized:false,canonical_promotion_authorized:false});

/**
 * Trusted host supplies the GitHub reader. Run verification inside this boundary;
 * never accept a caller-provided positive receipt as authorization.
 * This is a local evidence gate, not the external CERBERUS policy authority.
 */
export async function admitSourceEvidence({inventory,graph,get}={}) {
  try {
    const pinned=snapshotInventory(inventory);
    if(!verifyEvidenceCardDigest(graph).ok) return {admission:deny('GRAPH_DIGEST_INVALID'),verification:null};
    const pinnedGraph=structuredClone(graph);
    const g=validateSourceGraph(pinnedGraph,pinned);
    if(!g.ok) return {admission:deny(g.reason),verification:null};
    if(pinnedGraph.counts.relations<MIN_RELATIONS) return {admission:deny('GRAPH_LINK_FLOOR'),verification:null};
    const verification=await verifySourceInventory(pinned,get);
    if(verification.verdict!=='VERIFIED_PINNED_SNAPSHOT'||verification.failures.length||
       verification.inventory_sha256!==inventoryDigest(pinned)||
       verification.trees.length!==2||verification.verified_run_ids.length<9||
       verification.release_authorized!==false||verification.canonical_promotion_authorized!==false) {
      return {admission:deny('SOURCE_EVIDENCE_NOT_VERIFIED'),verification};
    }
    if(!verifyEvidenceCardDigest(graph).ok || graph.contentDigest!==pinnedGraph.contentDigest) {
      return {admission:deny('GRAPH_CHANGED_DURING_VERIFICATION'),verification};
    }
    return {admission:{...deny(null),decision:'ALLOW_READ_ONLY_EVIDENCE',
      inventory_sha256:verification.inventory_sha256,graph_digest:pinnedGraph.contentDigest},verification};
  } catch {
    return {admission:deny('EVIDENCE_ADMISSION_FAILED'),verification:null};
  }
}
