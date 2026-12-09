import { safeCopy,timeOk,requireThat,publicReason } from './contracts.mjs';
import { createBudgetedGateway } from './gateway.mjs';
import { reconstructInventory } from './refresh.mjs';
import { computeInventoryDelta } from './delta.mjs';
import { planRevalidation } from './revalidation.mjs';
import { runSourceEvidenceConvergence } from '../source-evidence-convergence.mjs';
import { buildBundle } from './bundle.mjs';
import { auditContinuumArchive } from './audit.mjs';
import { continuumDiagnostics } from './diagnostics.mjs';
import { pendingFabricEvents } from './outbox.mjs';

/** Explicit refresh, verification, local durable commit, and read-back. No external writes. */
export async function runContinuum({baseline,plan,get,archive,now=()=>new Date().toISOString(),maxCalls=128}={}){
  let gateway,inventory,delta,revalidation,audit;
  try{
    requireThat(archive&&typeof archive.append==='function'&&typeof archive.read==='function','ARCHIVE_REQUIRED');
    const pinned=safeCopy(baseline), pins=safeCopy(plan), observedAt=now();
    requireThat(timeOk(observedAt),'RUNTIME_TIME');
    gateway=createBudgetedGateway({get,maxCalls,maxParallel:1});
    // Refuse a corrupt local journal before reading or writing external evidence.
    audit=await auditContinuumArchive(archive);
    requireThat(audit.verdict==='LOCAL_JOURNAL_INTEGRITY_VERIFIED','ARCHIVE_NOT_READY');
    inventory=await reconstructInventory({baseline:pinned,plan:pins,read:gateway.read,observedAt});
    delta=computeInventoryDelta(pinned,inventory);
    revalidation=planRevalidation(delta);
    const result=await runSourceEvidenceConvergence({inventory,get:gateway.read,now:()=>observedAt});
    requireThat(result.verdict==='ALLOW_READ_ONLY_EVIDENCE','RUNTIME_EVIDENCE_DENIED');
    const bundle=buildBundle(inventory,result);
    const persisted=await archive.append(bundle);
    audit=await auditContinuumArchive(archive);
    requireThat(audit.verdict==='LOCAL_JOURNAL_INTEGRITY_VERIFIED','ARCHIVE_READBACK_FAILED');
    const outbox=await pendingFabricEvents(archive);
    const verdict='LOCAL_SNAPSHOT_ARCHIVED';
    return {verdict,bundle_digest:bundle.contentDigest,persisted,delta,revalidation,outbox,audit,
      diagnostics:continuumDiagnostics({gateway,inventory,delta,plan:revalidation,audit,verdict}),
      execution_authorized:false};
  }catch(error){
    const reason=publicReason(error);
    return {verdict:'DENY',reason,execution_authorized:false,
      diagnostics:continuumDiagnostics({gateway,inventory,delta,plan:revalidation,audit,verdict:'DENY',reason})};
  }
}
