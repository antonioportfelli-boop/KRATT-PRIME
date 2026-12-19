import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './tw4-fixture.mjs';
import { digest } from '../src/sovereign-cia-trust.mjs';
import { CANDIDATE_CI_POLICY, CANDIDATE_CI_POLICY_DOMAIN, verifyCandidateCiEvidence } from '../src/sovereign-candidate-ci-evidence.mjs';

async function setup() {
  const f = await fixture();
  const policy = {schema:CANDIDATE_CI_POLICY,tenantIdentity:'tenant-a',revision:7,
    candidateManifestDigest:digest('fixture-candidate',{id:'a'}),sourceTree:'e'.repeat(40),
    expiresAt:Date.now()+60_000,ciPin:structuredClone(f.host.policy.ciPin)};
  const host = {...f.host,readCandidateCiPolicy:()=>policy};
  return {f,policy,host,verify:(input=f.request.ci)=>verifyCandidateCiEvidence(input,host)};
}

test('reuses provider identity, exact run attempt and artifact verification and binds exact tree and host policy',async()=>{
  const {verify,policy} = await setup();
  const r = await verify();
  assert.equal(r.status,'WORKFLOW_ARTIFACT_VERIFIED');
  assert.equal(r.sourceTree,policy.sourceTree);
  assert.equal(r.candidateManifestDigest,policy.candidateManifestDigest);
  assert.equal(r.policyRevision,7);
  assert.equal(r.policyDigest,digest(CANDIDATE_CI_POLICY_DOMAIN,policy));
  assert.equal(r.attempt,'2');
  assert.equal(r.artifactScope,'WORKFLOW_RUN_ARCHIVE');
  assert.equal(r.admission,'DENY');
  assert.equal(r.dispatchAllowed,false);
  const {receiptDigest,...body}=r;
  assert.equal(receiptDigest,digest(r.domainSeparator,body));
  assert.deepEqual(await verify(),r);
});

test('rejects source tree, run attempt and archive bytes that do not match the host pin',async()=>{
  const {verify,policy,f} = await setup();
  policy.sourceTree='f'.repeat(40);
  assert.equal((await verify()).status,'UNVERIFIED');
  policy.sourceTree='e'.repeat(40);
  policy.ciPin.executionAttempt='1';
  assert.equal((await verify()).status,'UNVERIFIED');
  policy.ciPin.executionAttempt='2';
  assert.equal((await verify({...f.request.ci,artifact:Buffer.from('different archive')})).status,'UNVERIFIED');
});

test('rejects discovery of changed policy or revoked signer after provider await',async()=>{
  const {f,host,policy,verify} = await setup();
  host.fetchImpl=async (...args)=>{
    const result=await f.host.fetchImpl(...args);
    if(args[0].includes('/actions/artifacts/'))policy.revision++;
    return result;
  };
  assert.equal((await verify()).status,'UNVERIFIED');
  host.fetchImpl=async (...args)=>{
    const result=await f.host.fetchImpl(...args);
    if(args[0].includes('/actions/artifacts/'))host.oidcKey={...host.oidcKey,revoked:true};
    return result;
  };
  assert.equal((await verify()).status,'UNVERIFIED');
});

test('expired or missing policy and caller-supplied verdict never verify',async()=>{
  const {f,host,policy,verify}=await setup();
  assert.equal((await verify({...f.request.ci,verified:true})).status,'UNVERIFIED');
  policy.expiresAt=Date.now()-1;
  assert.equal((await verify()).status,'UNVERIFIED');
  delete host.readCandidateCiPolicy;
  assert.equal((await verify()).status,'UNVERIFIED');
});
