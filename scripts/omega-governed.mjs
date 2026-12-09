#!/usr/bin/env node
import { lstat, realpath } from "node:fs/promises";
import { dirname, basename, join, resolve } from "node:path";
import { PrimeStore } from "../packages/kratt-core/src/prime-store.mjs";
import { createOmegaAuthority } from "../packages/kratt-orchestrator/src/omega/phase2-authority.mjs";
import { phase2Capabilities } from "../packages/kratt-orchestrator/src/omega/phase2-capabilities.mjs";
import { createOmegaPhase2Runtime, prepareOmegaPhase2Task } from "../packages/kratt-orchestrator/src/omega/phase2-runtime.mjs";
import { readBoundedOmegaJson } from "./lib/omega-json.mjs";

const print = data => console.log(JSON.stringify(data));
const escape = data => String(data).replace(/[&<>"']/g,x=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[x]);

function report(status) {
  const entries=Object.entries(status).map(([key,value])=>
    `<tr><th scope="row">${escape(key)}</th><td>${escape(value)}</td></tr>`).join("");
  return `<!doctype html><html lang="en"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>OMEGA II · Local resource audit</title>
<style>body{font:1rem system-ui;margin:2rem auto;padding:0 1rem;max-width:48rem}table{border-collapse:collapse;width:100%}th,td{border-bottom:1px solid #999;padding:.5rem;text-align:left;overflow-wrap:anywhere}</style>
<main><h1>OMEGA II resource audit</h1><p>Read-only snapshot. Local compute units; no financial operations or external connectivity.</p>
<table><caption>Verified local journal summary</caption><tbody>${entries}</tbody></table></main></html>`;
}

async function privateJournal(path) {
  const absolute=resolve(path);
  const directory=await realpath(dirname(absolute));
  const owner=typeof process.getuid==="function"?process.getuid():null;
  const parent=await lstat(directory);
  if (!parent.isDirectory() || (parent.mode&0o077) || (owner!==null && parent.uid!==owner))
    throw Error("PRIVATE_JOURNAL_DIRECTORY_REQUIRED");
  const canonical=join(directory,basename(absolute));
  try {
    const meta=await lstat(canonical);
    if (!meta.isFile() || meta.nlink!==1 || (meta.mode&0o077) ||
        (owner!==null && meta.uid!==owner) || meta.size>4*1024*1024)
      throw Error("PRIVATE_JOURNAL_REQUIRED");
  } catch(error) { if (error.code!=="ENOENT") throw error; }
  return canonical;
}

async function main(args) {
  const [command,configFile,journalFile,taskFile,grantFile]=args;
  if (command==="--capabilities" && args.length===1) {
    print(phase2Capabilities); return 0;
  }
  if (command==="--describe" && args.length===2) {
    const {taskId,requestDigest,inputDigest,principalId,capabilityId,policyVersion,
      units,capabilityVersion}=prepareOmegaPhase2Task(await readBoundedOmegaJson(configFile,{maxBytes:32768}));
    print({taskId,requestDigest,inputDigest,principalId,capabilityId,policyVersion,units,capabilityVersion});
    return 0;
  }
  const mutate=["--execute","--expire-unclaimed","--reconcile-projection"].includes(command);
  const taskCommand=new Map([["--execute","process"],["--inspect","inspect"],["--reconcile-projection","reconcileProjection"]]);
  const valid=taskCommand.has(command)?args.length===5:
    ["--status","--status-html","--expire-unclaimed"].includes(command) && args.length===3;
  if (!valid) {
    console.error("Usage: omega-governed.mjs --capabilities | --describe TASK.json | (--status | --status-html | --expire-unclaimed) HOST.json PRIVATE_DIR/JOURNAL.jsonl | (--execute | --inspect | --reconcile-projection) HOST.json PRIVATE_DIR/JOURNAL.jsonl TASK.json GRANT.json");
    return 2;
  }
  const config=await readBoundedOmegaJson(configFile,{maxBytes:32768,trusted:true});
  const keys=["accountId","capacityUnits","sourceCommit","policyVersion","trustedKeys","stop","revokedKeys"];
  if (!config || Object.keys(config).length!==keys.length || !keys.every(key=>Object.hasOwn(config,key)) ||
      typeof config.stop!=="boolean" || !Array.isArray(config.revokedKeys) || config.revokedKeys.length>128 ||
      config.revokedKeys.some(key=>typeof key!=="string" || key.length>160))
    throw Error("HOST_CONFIGURATION_INVALID");
  const journal=await privateJournal(journalFile);
  for (const inputFile of [configFile,taskFile,grantFile].filter(Boolean)) {
    if (await realpath(inputFile)===journal) throw Error("JOURNAL_INPUT_ALIAS");
  }
  const authority=createOmegaAuthority({audience:`omega-local:${config.accountId}`,policyVersion:config.policyVersion,
    trustedKeys:config.trustedKeys,isEmergencyStopped:()=>config.stop,
    isRevoked:grant=>config.revokedKeys.includes(`${grant.issuer}/${grant.keyId}`)});
  const runtime=createOmegaPhase2Runtime({...config,enabled:(mutate || command==="--inspect")&&!config.stop,authority,
    store:new PrimeStore({path:journal})});
  const result=taskCommand.has(command)?await runtime[taskCommand.get(command)](
    await readBoundedOmegaJson(taskFile,{maxBytes:32768}),
    await readBoundedOmegaJson(grantFile,{maxBytes:4096})):
    command==="--expire-unclaimed"?await runtime.expireUnclaimed():await runtime.status();
  if (command==="--status-html") console.log(report(result)); else print(result);
  return ["OK","COMPLETED","REPLAYED","VERIFIED_LOCAL_RECORD","RECONCILED_LOCAL_PROJECTION"].includes(result.status)?0:1;
}

try {process.exitCode=await main(process.argv.slice(2));}
catch {console.error("OMEGA_GOVERNED_INPUT_OR_PRIVATE_JOURNAL_REJECTED"); process.exitCode=2;}
