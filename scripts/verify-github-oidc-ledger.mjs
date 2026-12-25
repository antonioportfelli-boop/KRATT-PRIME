#!/usr/bin/env node
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { runGitHubOidcOfflineLedgerAudit } from "../packages/kratt-orchestrator/src/github-oidc-offline-ledger-audit.mjs";

// Offline audit never needs credentials; remove inherited token variables from
// this process so accidental environment configuration cannot be reused.
delete process.env.GITHUB_TOKEN;
delete process.env.GH_TOKEN;

function safeCode(error){
 const message=typeof error?.message==="string"?error.message:"";
 return /^[A-Z0-9_:-]{3,160}$/.test(message)?message:"UNEXPECTED_FAILURE";
}
try{
 if(process.argv.length!==2)throw new Error("GITHUB_OIDC_OFFLINE_AUDIT_NO_COMMAND_LINE_ARGUMENTS");
 const repositoryRoot=resolve(dirname(fileURLToPath(import.meta.url)),"..");
 const result=await runGitHubOidcOfflineLedgerAudit({
  storePath:process.env.KRATT_OIDC_PRIMESTORE_PATH,
  repositoryRoot,
 });
 process.stdout.write(JSON.stringify(result,null,2)+"\n");
}catch(error){
 process.stderr.write(JSON.stringify({
  status:"DENY",
  code:safeCode(error),
  networkAccess:false,
  externalWrites:false,
  registryWrites:false,
  journalWrites:false,
  runtimeAuthority:"NONE",
  productionAdmission:"DENY",
 })+"\n");
 process.exitCode=1;
}
