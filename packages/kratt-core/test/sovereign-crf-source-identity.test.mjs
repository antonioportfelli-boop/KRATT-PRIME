import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import {
  CIA_VERSION, createTrustStore, digest, signStatement
} from '../src/sovereign-cia-trust.mjs';
import { REQUIRED } from '../src/sovereign-release-preflight.mjs';
import {
  CRF_SOURCE_IDENTITY_V2, sameCrfRepositoryIdentityV2,
  verifyCrfRepositoryIdentityV2
} from '../src/sovereign-crf-source-identity.mjs';

const now=Date.parse('2026-12-15T20:00:00Z');
const tenant='ftc-source-test';
const rootSha='a'.repeat(40);
const sourceSha='b'.repeat(40);
const repository='gitlab.com/3xtrinity/goliath-os';
const modulePath='.';
const repositoryId='80718519';

function fixture({revoked=false}={}) {
  const pair=generateKeyPairSync('ed25519');
  const trust=createTrustStore({revision:4,keys:[{
    keyId:'root-v2',component:'ARHIDEKT',tenant,sourceSha:rootSha,
    publicKeyPem:pair.publicKey.export({type:'spki',format:'pem'}),
    notBefore:now-10000,notAfter:now+100000,revoked
  }]},{minimumRevision:4});
  const pin={repository,sha:sourceSha,modulePath};
  const manifest={
    version:'sovereign-crf/v1',tenant,releaseId:'source-identity-test',revision:2,
    components:REQUIRED.map(id=>({
      id,candidates:id==='goliath-os'?[pin]:[],
      selected:id==='goliath-os'?pin:null
    })),
    defaultPolicy:'DENY',autoMerge:false,liveFinancialOperations:false
  };
  const host={tenant,minimumRevision:2,rootSourceSha:rootSha,now,trust};
  const approvalBody={
    version:CIA_VERSION,keyId:'root-v2',issuedAt:now-5000,expiresAt:now+50000,
    tenant,manifestDigest:digest('crf-release',manifest),revision:manifest.revision,
    decision:'APPROVE_SOURCE_SELECTION'
  };
  const approval=signStatement('crf-release-approval',approvalBody,pair.privateKey);
  const identityBody={
    version:CRF_SOURCE_IDENTITY_V2,keyId:'root-v2',
    issuedAt:now-4000,expiresAt:now+40000,tenant,componentId:'goliath-os',
    provider:'gitlab',repositoryId,repositoryPath:repository,
    commitSHA:sourceSha,modulePath,manifestDigest:approvalBody.manifestDigest
  };
  const statement=signStatement('crf-repository-identity-v2',identityBody,pair.privateKey);
  return {manifest,approval,statement,host,identityBody,pair,identityBody};
}

test('FTC-02 verifies provider-native GitLab project identity under a separately signed V1 release',()=>{
  const f=fixture();
  const result=verifyCrfRepositoryIdentityV2(f.manifest,f.approval,f.statement,f.host,{componentId:'goliath-os'});
  assert.equal(result.status,'SOURCE_IDENTITY_V2_SIGNED_ONLY');
  assert.equal(result.admission,'DENY');
  assert.equal(result.sourceAuthenticated,false);
  assert.equal(result.sourceAcquisitionVerified,false);
  assert.equal(result.identity.repositoryId,'80718519');
  assert.equal(result.identity.commitSHA,sourceSha);
});

test('FTC-02 treats same commit under another immutable project ID as a different repository',()=>{
  const f=fixture();
  const left=f.statement.body;
  const right={...left,repositoryId:'81619867',repositoryPath:'gitlab.com/ARHIDEKT/goliath-os'};
  assert.equal(left.commitSHA,right.commitSHA);
  assert.equal(sameCrfRepositoryIdentityV2(left,right),false);
  assert.equal(sameCrfRepositoryIdentityV2(left,{...left}),true);
});

test('FTC-02 denies wrong provider path, repository ID shape, tenant, module path and selected commit',()=>{
  const cases=[
    {provider:'github'},
    {repositoryPath:'gitlab.com/ARHIDEKT/goliath-os'},
    {repositoryId:'080718519'},
    {tenant:'other-tenant'},
    {modulePath:'../escape'},
    {commitSHA:'c'.repeat(40)}
  ];
  for(const change of cases) {
    const f=fixture();
    const statement={body:{...f.statement.body,...change},signature:f.statement.signature};
    const result=verifyCrfRepositoryIdentityV2(f.manifest,f.approval,statement,f.host,{componentId:'goliath-os'});
    assert.equal(result.status,'BLOCKED',JSON.stringify(change));
  }
});

test('FTC-02 denies unsigned, revoked and expired root identity claims',()=>{
  const f=fixture();
  const invalid={body:{...f.statement.body,repositoryId:'81619867'},signature:f.statement.signature};
  assert.equal(verifyCrfRepositoryIdentityV2(f.manifest,f.approval,invalid,f.host,{componentId:'goliath-os'}).status,'BLOCKED');
  const revoked=fixture({revoked:true});
  assert.equal(verifyCrfRepositoryIdentityV2(revoked.manifest,revoked.approval,revoked.statement,revoked.host,{componentId:'goliath-os'}).status,'BLOCKED');
  const expired=fixture();
  expired.host.now=now+60000;
  assert.equal(verifyCrfRepositoryIdentityV2(expired.manifest,expired.approval,expired.statement,expired.host,{componentId:'goliath-os'}).status,'BLOCKED');
  console.log('FTC_SOURCE_IDENTITY_V2_CONFIRMED');
});
