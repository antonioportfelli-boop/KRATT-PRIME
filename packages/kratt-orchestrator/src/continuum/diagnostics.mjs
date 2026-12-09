import { seal,safeCopy } from './contracts.mjs';
export function continuumDiagnostics({gateway,inventory,delta,plan,audit,verdict,reason=null}={}){
  const stats=gateway?.stats?.()??{calls:0,active:0,failures:0};
  return seal({schema:'3xt-continuum-diagnostics/v1',verdict,reason,
    read_budget:safeCopy(stats),snapshot:inventory?{
      personal:inventory.repository_comparison.totals.personal_files,
      organization:inventory.repository_comparison.totals.organization_files,
      current_tip_verified:false}:null,
    changes:delta?.counts??null,review_jobs:plan?.jobs.length??0,
    archive:audit?{verdict:audit.verdict,pending:audit.pending??null}:null,
    external_authority_connected:false,execution_authorized:false,remote_delivery_verified:false});
}
