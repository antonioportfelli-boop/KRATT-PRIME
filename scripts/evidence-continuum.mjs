#!/usr/bin/env node
import { readFile } from 'node:fs/promises';
import { createContinuumArchive } from '../packages/kratt-orchestrator/src/continuum/archive.mjs';
import { runContinuum } from '../packages/kratt-orchestrator/src/continuum/runtime.mjs';
import { createGitHubEvidenceReader } from '../packages/kratt-orchestrator/src/source-inventory-verifier.mjs';
import { auditContinuumArchive } from '../packages/kratt-orchestrator/src/continuum/audit.mjs';
import { queryArchive } from '../packages/kratt-orchestrator/src/continuum/query.mjs';
import { pendingFabricEvents,acknowledgeLocalDelivery } from '../packages/kratt-orchestrator/src/continuum/outbox.mjs';

const [mode,journal,...args]=process.argv.slice(2);
try{
  if(!journal)throw new Error('USAGE');
  const archive=createContinuumArchive({path:journal});
  let result;
  if(mode==='refresh'&&args.length===1){
    const baseline=JSON.parse(await readFile(new URL('../reports/source-of-truth-inventory.json',import.meta.url),'utf8'));
    const plan=JSON.parse(await readFile(args[0],'utf8'));
    result=await runContinuum({baseline,plan,archive,get:createGitHubEvidenceReader({token:process.env.GITHUB_TOKEN||undefined})});
  }else if(mode==='audit'&&args.length===0)result=await auditContinuumArchive(archive);
  else if(mode==='list'&&args.length===0)result=await queryArchive(archive);
  else if(mode==='pending'&&args.length===0)result=await pendingFabricEvents(archive);
  else if(mode==='ack-local'&&args.length===3)result=await acknowledgeLocalDelivery(archive,{
    bundleDigest:args[0],eventId:args[1],receiptDigest:args[2],now:new Date().toISOString()});
  else throw new Error('USAGE');
  console.log(JSON.stringify(result,null,2));
  if(result.verdict==='DENY')process.exitCode=1;
}catch(error){
  console.error(JSON.stringify({verdict:'DENY',reason:error?.message==='USAGE'?'USAGE':'CLI_FAILED'}));
  process.exitCode=error?.message==='USAGE'?2:1;
}
