import test from "node:test";
import assert from "node:assert/strict";
import { execFile as callback } from "node:child_process";
import { generateKeyPairSync, sign } from "node:crypto";
import { mkdtemp, writeFile, readFile, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { canonicalOmegaAuthorityPayload } from "../src/omega/phase2-authority.mjs";
import { RATE_CAPABILITY } from "../src/omega/contract-rate.mjs";
const execFile=promisify(callback);
const script=fileURLToPath(new URL("../../../scripts/omega-governed.mjs",import.meta.url));
const run=(...args)=>execFile(process.execPath,[script,...args]);

test("governed CLI submits, restarts and audits without a server or write-capable UI",async t=>{
  const dir=await mkdtemp(join(tmpdir(),"omega-cli-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const host=join(dir,"host.json"),task=join(dir,"task.json"),grant=join(dir,"grant.json"),journal=join(dir,"journal");
  const {privateKey,publicKey}=generateKeyPairSync("ed25519");
  const sourceCommit="c7936694dbba20c7e7c5122c1cafcf7b241340cd";
  const config={accountId:"test",capacityUnits:7,sourceCommit,policyVersion:"v1",stop:false,revokedKeys:[],
    trustedKeys:[{issuer:"unit",keyId:"one",publicKey:publicKey.export({type:"spki",format:"pem"}),
      principals:["operator"],capabilities:[RATE_CAPABILITY]}]};
  const request={schemaVersion:2,taskId:"test-a",correlationId:"test-c",causationId:null,capabilityId:RATE_CAPABILITY,
    input:{quantity:84,duration:2},principalId:"operator",policyVersion:"v1",resourceLimits:{computeUnits:1},
    deadline:Date.now()+60_000,idempotencyKey:"test-idem-a"};
  await writeFile(host,JSON.stringify(config),{mode:0o600});
  await writeFile(task,JSON.stringify(request));
  const desc=JSON.parse((await run("--describe",task)).stdout);
  assert.equal(desc.units,1);
  const {units,capabilityVersion,...binding}=desc;
  const unsigned={schema:"3xt-omega-authority/v1",issuer:"unit",keyId:"one",audience:"omega-local:test",
    ...binding,nonce:"cli-test-nonce-001",issuedAt:new Date().toISOString(),expiresAt:new Date(request.deadline).toISOString()};
  const credential={...unsigned,signature:sign(null,canonicalOmegaAuthorityPayload(unsigned),privateKey).toString("base64url")};
  await writeFile(grant,JSON.stringify(credential));
  const execute=async()=>JSON.parse((await run("--execute",host,journal,task,grant)).stdout);
  const result=await execute();
  assert.equal(result.status,"COMPLETED");
  assert.deepEqual(result.receipt.result,{rate:42});
  const original=await readFile(journal);
  const replay=await execute();
  assert.equal(replay.status,"REPLAYED");
  assert.deepEqual(replay.receipt,result.receipt);
  const inspection=JSON.parse((await run("--inspect",host,journal,task,grant)).stdout);
  assert.equal(inspection.projection,"PUBLISHED");
  const settled=JSON.parse((await run("--reconcile-projection",host,journal,task,grant)).stdout);
  assert.equal(settled.receiptDigest,result.receipt.receiptDigest);
  const html=(await run("--status-html",host,journal)).stdout;
  assert.match(html,/Content-Security-Policy/);
  assert.match(html,/<th scope="row">availableUnits<\/th><td>6<\/td>/);
  assert.doesNotMatch(html,/signature|BEGIN PUBLIC KEY|test-a/);
  assert.deepEqual(await readFile(journal),original);
  if (process.platform!=="win32") {
    const alias=join(dir,"sym.json");
    await symlink(host,alias);
    await assert.rejects(()=>run("--status",alias,journal),{code:2});
  }
});

test("CLI rejects ambiguous JSON before preparing a signing descriptor",async t=>{
  const dir=await mkdtemp(join(tmpdir(),"omega-cli-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const input=join(dir,"bad.json");
  await writeFile(input,'{"input":{},"inp\\u0075t":{}}');
  await assert.rejects(()=>run("--describe",input),{code:2});
});
