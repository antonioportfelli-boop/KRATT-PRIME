#!/usr/bin/env node
import { readFile } from 'node:fs/promises';
import { createGitHubEvidenceReader } from '../packages/kratt-orchestrator/src/source-inventory-verifier.mjs';
import { runSourceEvidenceConvergence } from '../packages/kratt-orchestrator/src/source-evidence-convergence.mjs';

const args=process.argv.slice(2);
if(!(args.length===1&&args[0]==='--live')&&
   !(args.length===3&&args[0]==='--live'&&['--path','--blob'].includes(args[1]))) {
  console.error('Usage: node scripts/source-evidence-convergence.mjs --live [--path PATH | --blob SHA]');
  process.exitCode=2;
} else {
  try {
    const inventory=JSON.parse(await readFile(new URL('../reports/source-of-truth-inventory.json',import.meta.url),'utf8'));
    const selector=args.length===3?{[args[1].slice(2)]:args[2]}:undefined;
    const result=await runSourceEvidenceConvergence({inventory,selector,
      get:createGitHubEvidenceReader({token:process.env.GITHUB_TOKEN||undefined})});
    console.log(JSON.stringify(result,null,2));
    process.exitCode=result.verdict==='ALLOW_READ_ONLY_EVIDENCE'?0:1;
  } catch {
    console.error(JSON.stringify({verdict:'DENY',reason:'INITIALIZATION_FAILED'}));
    process.exitCode=1;
  }
}
