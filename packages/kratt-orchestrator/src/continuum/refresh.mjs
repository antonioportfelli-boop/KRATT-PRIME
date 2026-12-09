import { REPOSITORIES,SHA,timeOk,exactKeys,idOk,requireThat,safeCopy } from './contracts.mjs';
import { loadPinnedTree } from './tree.mjs';
import { collectMergeReceipt,collectMainReceipt } from './merge.mjs';
import { buildSourceEvidenceGraph } from '../source-evidence-graph.mjs';

/** Produce a new candidate without rewriting the historic register or claiming current-tip freshness. */
export async function reconstructInventory({baseline,plan,read,observedAt}={}){
  const old=safeCopy(baseline), p=safeCopy(plan);
  requireThat(timeOk(observedAt)&&exactKeys(p,['personal','organization','mainRunId','merges'])&&
    SHA.test(p.personal??'')&&SHA.test(p.organization??'')&&idOk(p.mainRunId)&&
    Array.isArray(p.merges)&&p.merges.length>=2&&p.merges.length<=32,'REFRESH_PLAN');
  requireThat(old.policy?.decision==='NOT_DECLARED'&&old.policy.permanent_canonical_repository===null,'REFRESH_POLICY');
  const personal=await loadPinnedTree(read,{repository:REPOSITORIES['kratt-prime-personal'],revision:p.personal});
  const organization=await loadPinnedTree(read,{repository:REPOSITORIES['kratt-prime-organization'],revision:p.organization});
  const records=[];
  for(const receipt of p.merges)records.push(await collectMergeReceipt(read,receipt));
  requireThat(new Set(records.map(r=>r.number)).size===records.length&&[110,111].every(n=>records.some(r=>r.number===n)),'REFRESH_MERGES');
  const allRuns=records.flatMap(r=>Object.keys(r.ci).filter(k=>Number.isSafeInteger(r.ci[k])).map(k=>r.ci[k]));
  requireThat(new Set([...allRuns,p.mainRunId]).size===allRuns.length+1,'REFRESH_RUN_DUPLICATE');
  const main=await collectMainReceipt(read,{sha:p.personal,runId:p.mainRunId});
  const a=new Map(personal.files.map(f=>[f.path,f.blob_sha]));
  const b=new Map(organization.files.map(f=>[f.path,f.blob_sha]));
  const common_files=[],personal_only_files=[],organization_only_files=[];
  for(const [path,sha] of a){
    if(b.has(path)) common_files.push({path,personal_blob_sha:sha,organization_blob_sha:b.get(path),
      state:sha===b.get(path)?'IDENTICAL_BLOB':'DIVERGED_BLOB'});
    else personal_only_files.push({path,blob_sha:sha});
  }
  for(const [path,sha] of b)if(!a.has(path))organization_only_files.push({path,blob_sha:sha});
  const identical=common_files.filter(f=>f.state==='IDENTICAL_BLOB').length;
  const totals={personal_files:a.size,organization_files:b.size,common_relative_paths:common_files.length,
    identical_blobs:identical,diverged_blobs:common_files.length-identical,
    personal_only_paths:personal_only_files.length,organization_only_paths:organization_only_files.length};
  const inventory={...old,observed_at:observedAt.slice(0,10)};
  inventory.repository_comparison={totals,common_files,personal_only_files,organization_only_files,
    note:'Reconstructed from complete pinned Git trees. No current-tip, canonical ownership or release claim.'};
  for(const [id,tree] of [['kratt-prime-personal',personal],['kratt-prime-organization',organization]]){
    const r=inventory.repositories.find(x=>x.id===id);
    requireThat(r?.full_name===tree.repository,'REFRESH_REPOSITORY');
    r.observed_head=tree.revision;r.tree_entries=tree.tree_entries;r.file_count=tree.files.length;
    r.status='READ_VERIFIED';
    if(id==='kratt-prime-personal')r.write_evidence.latest_merged_prs=records.map(x=>({
      number:x.number,merge_commit:x.merge_commit_sha,merged_at:x.merged_at,head_sha:x.head}));
  }
  inventory.work_items.github_pull_requests=[
    ...old.work_items.github_pull_requests.filter(r=>!records.some(x=>x.number===r.number)),...records];
  inventory.work_items.current_personal_main=main;
  inventory.refresh_scope={schema:'3xt-refresh-scope/v1',observed_at:observedAt,
    pinned_trees:[personal,organization].map(({files,...t})=>({...t,blob_count:files.length})),
    refreshed_merge_prs:records.map(r=>r.number),unrefreshed_fields:'Other work items, services and classifications are historical baseline context.',
    current_tip_verified:false,canonical_promotion_authorized:false};
  buildSourceEvidenceGraph(inventory);
  return inventory;
}
