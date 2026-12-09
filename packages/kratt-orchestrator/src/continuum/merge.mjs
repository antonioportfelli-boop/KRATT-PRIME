import { REPOSITORIES,WORKFLOWS,SHA,idOk,timeOk,exactKeys,requireThat } from './contracts.mjs';
const repo=REPOSITORIES['kratt-prime-personal'];
const prefix='/repos/'+repo;
export async function verifyWorkflow(read,{id,head,event,name}){
  requireThat(idOk(id)&&SHA.test(head??''),'RUN_PIN_INVALID');
  const run=await read(prefix+'/actions/runs/'+id);
  requireThat(run?.id===id&&run.head_sha===head&&run.event===event&&run.name===name&&
    run.repository?.full_name===repo&&run.status==='completed'&&run.conclusion==='success','RUN_PIN_MISMATCH');
  return id;
}
export async function collectMergeReceipt(read,plan){
  requireThat(exactKeys(plan,['number','head','merge','runs'])&&idOk(plan.number)&&SHA.test(plan.head??'')&&
    SHA.test(plan.merge??'')&&exactKeys(plan.runs,Object.keys(WORKFLOWS)),'PR_PLAN_INVALID');
  const pr=await read(prefix+'/pulls/'+plan.number);
  requireThat(pr?.number===plan.number&&pr.state==='closed'&&pr.merged===true&&pr.draft===false&&
    pr.head?.repo?.full_name===repo&&pr.head.sha===plan.head&&pr.base?.repo?.full_name===repo&&
    pr.base.ref==='main'&&pr.merge_commit_sha===plan.merge&&timeOk(pr.merged_at)&&
    typeof pr.head.ref==='string'&&pr.head.ref.length>0,'PR_PIN_MISMATCH');
  const runs={};
  for(const [key,name] of Object.entries(WORKFLOWS)){
    runs[key]=await verifyWorkflow(read,{id:plan.runs[key],head:plan.head,event:'pull_request',name});
  }
  requireThat(new Set(Object.values(runs)).size===4,'PR_DUPLICATE_RUN');
  return {number:pr.number,state:'CLOSED',draft:false,merged:true,head:pr.head.sha,branch:pr.head.ref,
    merged_at:pr.merged_at,merge_commit_sha:pr.merge_commit_sha,
    next_action:'Verify post-merge evidence at the pinned snapshot; no external execution approval.',
    ci:{...runs,all:'SUCCESS',head_sha:pr.head.sha,event:'pull_request'}};
}
export async function collectMainReceipt(read,{sha,runId}){
  await verifyWorkflow(read,{id:runId,head:sha,event:'push',name:'CI'});
  return {branch:'main',sha,push_ci:{run_id:runId,head_sha:sha,event:'push',conclusion:'success'}};
}
