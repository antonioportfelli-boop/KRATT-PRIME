import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './tw4-fixture.mjs';
import { verifyCiProvenance } from '../src/sovereign-ci-provenance.mjs';
import { EXECUTION_KIND, verifyExecutionAttestation } from '../src/sovereign-execution-attestation.mjs';
import { createRuntimeAuthorization } from '../src/sovereign-runtime-authorization.mjs';
import { createPostgresNonceLedger } from '../src/sovereign-nonce-ledger.mjs';
import { verifyFederatedProofs } from '../src/sovereign-proof-federation.mjs';
import { digest } from '../src/sovereign-cia-trust.mjs';

const ci = (f,input=f.request.ci) => verifyCiProvenance(input,{...f.host,ciPin:f.host.policy.ciPin});
const denied = r => {
  assert.equal(r.status,'DENY');
  assert.equal(r.admission,'DENY');
};
const verify = f => verifyExecutionAttestation(f.request,f.host);
const binding = f => ({host:f.host,ci:f.request.ci});

test('controlled GitHub and GitLab flows require API, RS256, artifact, CRF and CIA independently',async()=>{
  for (const component of ['kratt-prime','goliath-os']) {
    const f = await fixture(component);
    const r = await verify(f);
    assert.equal(r.status,'EVIDENCE_VERIFIED');
    assert.equal(r.productionAdmission,'DENY');
    assert.equal(r.admission,'DENY');
    assert.ok(r.ci.apiObserved && r.ci.executionIdentityVerified && r.ci.artifactProvenanceVerified &&
      r.ci.workflowExecutionVerified);
    assert.equal(JSON.stringify(r).includes(f.request.ci.token),false);
    const partial = await ci(f,{...f.request.ci,token:null});
    denied(partial);
    assert.equal(partial.apiObserved,true);
    assert.equal(partial.executionIdentityVerified,false);
    assert.equal(partial.workflowExecutionVerified,false);
  }
});

test('valid signature over a different issuer, audience, subject, source, event or workflow cannot substitute',async()=>{
  const f = await fixture();
  const secs = Math.floor(Date.now()/1000);
  for (const change of [{iss:'https://untrusted.invalid'},{aud:'other'},{sub:'other'},{sha:'main'},
    {repository_id:'321'},{repository:'org/other'},{workflow_sha:'0'.repeat(40)},{workflow_ref:'refs/heads/main'},
    {run_id:'999'},{run_attempt:'1'},{event_name:'pull_request_target'},{exp:secs-1},{iat:secs+60},
    {exp:secs+7200},{nbf:secs+20},{jti:null}]) {
    denied(await ci(f,{...f.request.ci,token:f.jwt(change)}));
  }
  for (const header of [{alg:'none'},{alg:'HS256'},{kid:'other'},{jku:'https://untrusted.invalid/keys'}]) {
    denied(await ci(f,{...f.request.ci,token:f.jwt({},header)}));
  }
  const [h,p,s] = f.request.ci.token.split('.');
  for (const token of [h+'.'+p+'.',h+'.'+p+'.'+(s.startsWith('A')?'B':'A')+s.slice(1),'not.a.jwt']) {
    denied(await ci(f,{...f.request.ci,token}));
  }
  f.host.oidcKey.revoked = true;
  denied(await ci(f));
});

test('GitLab job, pipeline, config revision and project must agree with both authorities',async()=>{
  const f = await fixture('goliath-os');
  for (const change of [{job_project_id:'456'},{project_path:'fork/repo'},{project_id:'456'},{job_id:'63'},
    {pipeline_id:'9'},{ci_config_sha:null},{ci_config_ref_uri:'bad'},{pipeline_source:'web'}]) {
    denied(await ci(f,{...f.request.ci,token:f.jwt(change)}));
  }
  f.responses.set(f.base+'/jobs/62/artifacts',Buffer.from('modified remote archive'));
  const r = await ci(f);
  denied(r);
  assert.ok(r.apiObserved && r.executionIdentityVerified && !r.artifactProvenanceVerified);
  f.job.status = 'failed';
  assert.equal((await ci(f)).apiObserved,false);
});

test('authenticated API tampering, replay of a different attempt and partial pages fail closed',async()=>{
  const f = await fixture();
  const page = f.responses.get(f.base+'/actions/runs/51/attempts/2/jobs?per_page=100');
  for (const [obj,changes] of [[f.meta,{id:32,full_name:'org/wrong',archived:true}],
    [f.run,{id:70,event:'schedule',head_sha:'main',workflow_id:89,path:'wrong.yml',run_attempt:1,
      conclusion:'failure',status:'queued',head_repository:{id:5}}],
    [f.job,{id:77,head_sha:'9'.repeat(40),name:'other',run_id:19,conclusion:'skipped',status:'pending'}],
    [page,{total_count:2}],[f.archive,{id:90,digest:'sha256:'+'0'.repeat(64),expired:true,
      name:'other',size_in_bytes:999,created_at:'2000-01-01',workflow_run:{id:51,repository_id:12}}]]) {
    for (const [key,value] of Object.entries(changes)) {
      const before = obj[key];
      obj[key] = value;
      denied(await ci(f));
      obj[key] = before;
    }
  }
  assert.equal((await ci(f)).status,'WORKFLOW_VERIFIED');
});

test('forged status, outage, redirect, oversized body or invalid scope cannot replace API evidence',async()=>{
  const f = await fixture();
  const get = f.host.fetchImpl;
  for (const reply of [
    ()=>{throw Error('sensitive provider detail');},
    ()=>new Response('{}',{status:503}),()=>Response.redirect('https://example.invalid'),
    ()=>new Response('x'.repeat(1048577),{headers:{'content-type':'application/json'}})
  ]) {
    f.host.fetchImpl = reply;
    const r = await ci(f,{...f.request.ci,status:'success',workflowExecutionVerified:true});
    denied(r);
    assert.equal(r.apiObserved,false);
    assert.equal(JSON.stringify(r).includes('sensitive'),false);
  }
  f.host.fetchImpl = get;
  const creds = f.host.credentialProvider;
  f.host.credentialProvider = async req=>({...await creds(req),permissions:{actions:'write'}});
  denied(await ci(f));
});

test('every signed execution field is checked, including independently re-signed substitutions',async()=>{
  const f = await fixture();
  const b = f.request.attestation.body;
  for (const field of Object.keys(b)) {
    const changed = {...b,[field]:typeof b[field] === 'number' ? 0 : 'other'};
    f.request.attestation = f.executor(EXECUTION_KIND,changed);
    if (field === 'keyId') f.request.attestation.body.keyId = 'other';
    denied(await verify(f));
  }
  f.request.attestation = f.executor('another-domain',b);
  denied(await verify(f));
  const reversed = Object.fromEntries(Object.entries(b).reverse());
  assert.equal(digest(EXECUTION_KIND,b),digest(EXECUTION_KIND,reversed));
  assert.notEqual(digest(EXECUTION_KIND,b),digest('another-domain',b));
});

test('revoked CIA keys, wrong request, modified evidence and altered local bytes always deny',async()=>{
  for (const revoked of ['root','capture','exec-kratt-prime']) denied(await verify(await fixture('kratt-prime',{revoked})));
  for (const mutate of [
    f=>f.host.challenge='0'.repeat(64), f=>f.host.tenant='other', f=>f.host.requestId='other',
    f=>f.host.policy.ciPin.commitSHA='main', f=>f.host.policy.operation='production',
    f=>f.request.engineering.records.jobs[0].passedCount=2, f=>f.request.engineering.identities[0].body.repositoryId='5',
    f=>f.request.ci.artifact[0]^=1, f=>f.request.attestation.signature='x'.repeat(86),
    f=>f.request.engineering.capture.signature='x'.repeat(86), f=>f.request.nonce.body.trustRevision++
  ]) {
    const f = await fixture();
    mutate(f);
    denied(await verify(f));
  }
});

test('verified evidence grants no authority without durable persistence or request approval',async()=>{
  const f = await fixture();
  const gate = createRuntimeAuthorization(f.host);
  assert.equal((await gate.verify(f.request)).status,'EVIDENCE_VERIFIED');
  denied(await gate.eligible(f.request));
  denied(await gate.authorize(f.request));
  denied(await gate.authorize(f.request,f.grant));
  denied(await gate.authorize({status:'EVIDENCE_VERIFIED'},f.grant));
  denied(await createPostgresNonceLedger(f.host).issue(f.request.nonce));
});

test('federation preserves signed originals and rejects duplicate, relabelled and unbound peers',async()=>{
  const peers = await Promise.all(['kratt-prime','frame-9','goliath-os'].map(id=>fixture(id)));
  const envelopes = peers.map(f=>f.envelope);
  const bindings = peers.map(binding);
  const r = await verifyFederatedProofs(envelopes,bindings);
  assert.equal(r.status,'EVIDENCE_VERIFIED');
  assert.equal(r.admission,'DENY');
  assert.deepEqual(r.proofs.map(p=>p.original),envelopes.map(e=>e.attestation));
  assert.deepEqual(r.proofs.map(p=>p.issuer),peers.map(f=>f.host.oidcKey.issuer));
  denied(await verifyFederatedProofs([envelopes[0],envelopes[0],envelopes[2]],bindings));
  denied(await verifyFederatedProofs([{...envelopes[0],componentId:'frame-9'}],[bindings[1]]));
  denied(await verifyFederatedProofs([{...envelopes[0],attestation:envelopes[1].attestation}],[bindings[0]]));
  for (const id of ['trinity-edge','pandora']) {
    const b = binding(peers[0]);
    b.host = {...b.host,policy:{...b.host.policy,componentId:id}};
    denied(await verifyFederatedProofs([{...envelopes[0],componentId:id}],[b]));
  }
  peers[1].host.challenge = '2'.repeat(64);
  denied(await verifyFederatedProofs(envelopes,bindings));
});

test('host trust rotation during async acquisition precludes even an evidence verdict',async()=>{
  const f = await fixture();
  const original = f.host.fetchImpl;
  f.host.fetchImpl = async (...args)=>{
    f.host.oidcKey.revoked = true;
    return original(...args);
  };
  denied(await createRuntimeAuthorization(f.host).verify(f.request));
});
