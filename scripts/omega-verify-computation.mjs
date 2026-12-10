#!/usr/bin/env node
import { createPublicKey } from "node:crypto";
import { readBoundedOmegaJson } from "./lib/omega-json.mjs";
import { createOmegaComputationVerifier } from "../packages/kratt-orchestrator/src/omega/phase3-attestation.mjs";

try {
  if (process.argv.length!==5) throw Error("ARGS");
  const [bundle,config,task]=await Promise.all([
    readBoundedOmegaJson(process.argv[2],{maxBytes:65536}),
    readBoundedOmegaJson(process.argv[3],{maxBytes:8192,trusted:true}),
    readBoundedOmegaJson(process.argv[4],{maxBytes:32768,trusted:true})
  ]);
  const fields=["issuer","keyId","audience","accountId","publicKey","sourceCommit"];
  if (!config || Object.keys(config).length!==fields.length || !fields.every(k=>Object.hasOwn(config,k))) throw Error("CONFIG");
  const {publicKey,...trust}=config;
  if (typeof publicKey!=="string" || publicKey.length>1024 || !publicKey.startsWith("-----BEGIN PUBLIC KEY-----")) throw Error("KEY");
  const verified=createOmegaComputationVerifier({...trust,publicKey:createPublicKey(publicKey)}).verify(bundle,task);
  console.log(JSON.stringify(verified));
  process.exitCode=verified.status==="VERIFIED_LOCAL_RECOMPUTATION"?0:1;
} catch {
  console.error("Usage: omega-verify-computation.mjs ATTESTATION.json PINNED_TRUST.json EXPECTED_TASK.json");
  process.exitCode=2;
}
