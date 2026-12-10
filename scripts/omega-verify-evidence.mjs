#!/usr/bin/env node
import { createPublicKey } from "node:crypto";
import { readBoundedOmegaJson } from "./lib/omega-json.mjs";
import { createOmegaAttestationVerifier } from "../packages/kratt-orchestrator/src/omega/phase3-attestation.mjs";

try {
  if (process.argv.length!==4) throw Error("ARGS");
  const [bundle,config]=await Promise.all([
    readBoundedOmegaJson(process.argv[2],{maxBytes:65536}),
    readBoundedOmegaJson(process.argv[3],{maxBytes:8192,trusted:true})
  ]);
  const fields=["issuer","keyId","audience","accountId","publicKey","expected"];
  if (!config || Object.keys(config).length!==fields.length || !fields.every(k=>Object.hasOwn(config,k))) throw Error("CONFIG");
  const {expected,publicKey,...trust}=config;
  if (typeof publicKey!=="string" || publicKey.length>1024 || !publicKey.startsWith("-----BEGIN PUBLIC KEY-----")) throw Error("KEY");
  const verified=createOmegaAttestationVerifier({...trust,publicKey:createPublicKey(publicKey)}).verify(bundle,expected);
  console.log(JSON.stringify(verified));
  process.exitCode=verified.status==="VERIFIED_LOCAL_ATTESTATION"?0:1;
} catch {
  console.error("Usage: omega-verify-evidence.mjs ATTESTATION.json PINNED_TRUST.json");
  process.exitCode=2;
}
