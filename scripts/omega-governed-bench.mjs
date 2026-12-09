#!/usr/bin/env node
import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { cpus, tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { PrimeStore } from "../packages/kratt-core/src/prime-store.mjs";
import { RATE_CAPABILITY } from "../packages/kratt-orchestrator/src/omega/contract-rate.mjs";
import { canonicalOmegaAuthorityPayload, createOmegaAuthority } from "../packages/kratt-orchestrator/src/omega/phase2-authority.mjs";
import { createOmegaPhase2Runtime, prepareOmegaPhase2Task } from "../packages/kratt-orchestrator/src/omega/phase2-runtime.mjs";

const directory=await mkdtemp(join(tmpdir(),"omega-governed-bench-"));
const now=Date.now(), count=24;
const asTime=ms=>new Date(ms).toISOString();
const {privateKey,publicKey}=generateKeyPairSync("ed25519");
const issuer="benchmark", keyId="ephemeral", audience="omega-local:benchmark", principalId="benchmark";
const policyVersion="bench-v1", capabilityId=RATE_CAPABILITY;
const path=join(directory,"benchmark.jsonl");
const owner=()=>createOmegaPhase2Runtime({store:new PrimeStore({path}),enabled:true,
  accountId:"benchmark",capacityUnits:count,sourceCommit:"f".repeat(40),now:()=>now,
  authority:createOmegaAuthority({audience,policyVersion,now:()=>now,
    trustedKeys:[{issuer,keyId,publicKey,principals:[principalId],capabilities:[capabilityId]}]})});
const p=(sorted,n)=>sorted[Math.ceil(sorted.length*n)-1];
const stats=samples=>{const sorted=[...samples].sort((a,b)=>a-b);
  return {p50Ms:p(sorted,.5),p95Ms:p(sorted,.95),maxMs:sorted.at(-1)};};
try {
  const signed=Array.from({length:count},(_,i)=>{
    const taskId=`task-${i}`;
    const task={schemaVersion:2,taskId,correlationId:taskId,causationId:null,capabilityId,principalId,policyVersion,
      input:{quantity:84,duration:2},resourceLimits:{computeUnits:1},deadline:now+60_000,idempotencyKey:taskId};
    const {inputDigest,requestDigest}=prepareOmegaPhase2Task(task);
    const unsigned={schema:"3xt-omega-authority/v1",issuer,keyId,audience,taskId,capabilityId,principalId,policyVersion,
      inputDigest,requestDigest,nonce:`ephemeral-benchmark-${i}`,issuedAt:asTime(now-1),expiresAt:asTime(now+60_000)};
    return [task,{...unsigned,signature:sign(null,canonicalOmegaAuthorityPayload(unsigned),privateKey).toString("base64url")}];
  });
  let runtime=owner();
  const execution=[],replay=[],receipts=[];
  for (const pair of signed) {
    const start=performance.now(); const result=await runtime.process(...pair); execution.push(performance.now()-start);
    assert.equal(result.status,"COMPLETED"); assert.equal(result.receipt.result.rate,42); receipts.push(result.receipt.receiptDigest);
  }
  runtime=owner();
  for (const [i,pair] of signed.entries()) {
    const start=performance.now(); const result=await runtime.process(...pair); replay.push(performance.now()-start);
    assert.equal(result.status,"REPLAYED"); assert.equal(result.receipt.receiptDigest,receipts[i]);
  }
  assert.equal((await runtime.status()).committedUnits,count);
  console.log(JSON.stringify({level:"LOCAL_BENCHMARK_ONLY",node:process.version,platform:process.platform,
    arch:process.arch,cpu:cpus()[0]?.model??"unknown",count,execution:stats(execution),replay:stats(replay),
    measured:"signature verification, ledger fsync and readback, computation, projection; fixtures/signing excluded"},null,2));
} finally {await rm(directory,{recursive:true,force:true});}
