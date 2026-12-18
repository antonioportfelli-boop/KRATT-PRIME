// In-process provider fixtures only. Ephemeral private keys never leave this module.
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { CIA_VERSION, createTrustStore, digest, signStatement } from '../src/sovereign-cia-trust.mjs';
import { CRF_SOURCE_IDENTITY_V2 } from '../src/sovereign-crf-source-identity.mjs';
import { REQUIRED } from '../src/sovereign-release-preflight.mjs';
import { CAPTURE_KIND, reconcileTrustedEngineeringEvidence } from '../src/sovereign-engineering-trusted-evidence.mjs';
import { NONCE_KIND } from '../src/sovereign-nonce-ledger.mjs';
import { EXECUTION_KIND, POLICY_KIND } from '../src/sovereign-execution-attestation.mjs';
import { APPROVAL_KIND } from '../src/sovereign-runtime-authorization.mjs';
import { EXCHANGE_KIND } from '../src/sovereign-proof-federation.mjs';

const rsa = generateKeyPairSync('rsa',{modulusLength:2048});
const enc = body => Buffer.from(JSON.stringify(body)).toString('base64url');
const signJwt = (payload,header) => {
  const input = enc(header)+'.'+enc(payload);
  return input+'.'+sign('RSA-SHA256',Buffer.from(input),rsa.privateKey).toString('base64url');
};
const repo = {
  'kratt-prime':['github','1440426380','antonioportfelli-boop/KRATT-PRIME'],
  'frame-9':['github','1408364881','antonioportfelli-boop/FRAME.9'],
  'goliath-os':['gitlab','86121543','goliath-os1/goliath-os']
};

export async function fixture(componentId='kratt-prime',{ttl=120000,revoked='',requestId='request-1',
  challenge='8'.repeat(64),nonceId='nonce-'+componentId}={}) {
  const now = Date.now();
  const tenant = 'sandbox-test';
  const [provider,repositoryId,repositoryPath] = repo[componentId];
  const gh = provider === 'github';
  const commitSHA = 'a'.repeat(40);
  const source = {provider,repositoryId,repositoryPath,ref:'refs/heads/main',sourceCommit:commitSHA};
  const candidate = {provider,repositoryId,sourceCommit:commitSHA};
  const gate = 'unit';
  const rules = {expected:[source],candidate,required:[gate],phases:['check'],edges:{}};
  const records = {...rules,observed:[{...source}],jobs:[{provider,repositoryId,checkedOutCommit:commitSHA,
    gate,status:'success',testCount:1,passedCount:1,failedCount:0,skippedCount:0}]};
  const engineeringPolicyDigest = digest('engineering-evidence-policy-v1',rules);
  const rootSourceSha = 'b'.repeat(40), evidenceSourceSha = 'c'.repeat(40);
  const keys = [];
  function signer(keyId,component,sourceSha) {
    const pair = generateKeyPairSync('ed25519');
    keys.push({keyId,tenant,component,sourceSha,notBefore:now-600000,notAfter:now+400000,
      revoked:false,publicKeyPem:pair.publicKey.export({type:'spki',format:'pem'})});
    return (kind,body)=>signStatement(kind,{...body,keyId},pair.privateKey);
  }
  const root = signer('root','ARHIDEKT',rootSourceSha);
  const evidence = signer('capture','toepaera',evidenceSourceSha);
  const executorKeyId = 'exec-'+componentId;
  const executor = signer(executorKeyId,componentId,commitSHA);
  const snapshot = {revision:4,keys};
  const trust = createTrustStore(snapshot,{minimumRevision:4});
  const window = {tenant,issuedAt:now-3000,expiresAt:now+ttl};
  const selected = {repository:provider+'.com/'+repositoryPath,sha:commitSHA,modulePath:'.'};
  const releaseManifest = {version:'sovereign-crf/v1',tenant,releaseId:'test',revision:1,
    components:REQUIRED.map(id=>id === componentId ? {id,selected,candidates:[selected]} : {id,candidates:[],selected:null}),
    defaultPolicy:'DENY',autoMerge:false,liveFinancialOperations:false};
  const manifestDigest = digest('crf-release',releaseManifest);
  const approval = root('crf-release-approval',{version:CIA_VERSION,...window,manifestDigest,
    revision:1,decision:'APPROVE_SOURCE_SELECTION'});
  const identity = root('crf-repository-identity-v2',{version:CRF_SOURCE_IDENTITY_V2,...window,componentId,
    provider,repositoryId,repositoryPath:selected.repository,commitSHA,modulePath:'.',manifestDigest});
  const evidenceDigest = digest('engineering-evidence-records-v1',records);
  const capture = evidence(CAPTURE_KIND,{version:CAPTURE_KIND,...window,requestId,manifestDigest,recordsDigest:evidenceDigest});
  const engineering = {releaseManifest,approval,identities:[identity],capture,records};
  const artifact = Buffer.from('controlled test archive');
  const artifactDigest = 'sha256:'+createHash('sha256').update(artifact).digest('hex');
  const workflow = gh ? '.github/workflows/check.yml' : '.gitlab-ci.yml';
  const p = {provider,repositoryId,repositoryPath,commitSHA,workflowIdentity:gh?'12':workflow,
    workflowRevision:commitSHA,workflowRef:(gh?repositoryPath+'/':'gitlab.com/'+repositoryPath+'//')+
      workflow+'@refs/heads/main',executionRunId:'51',executionAttempt:gh?'2':'62',jobId:'62',jobName:gate,
    event:'push',artifactId:gh?'73':'62',artifactName:'sandbox.zip',artifactDigest,
    subject:gh?'repo:'+repositoryPath+':ref:refs/heads/main':'project_path:'+repositoryPath+':ref_type:branch:ref:main',
    audience:'urn:tw4:controlled-test'};
  const issuer = gh?'https://token.actions.githubusercontent.com':'https://gitlab.com';
  const oidcKey = {kid:'fixture',issuer,publicKey:rsa.publicKey,revoked:false};
  const iat = Math.floor(now/1000)-5;
  const claims = {iat,nbf:iat,exp:iat+180,jti:'test-job',iss:issuer,sub:p.subject,aud:p.audience,sha:commitSHA,
    ...gh?{repository_id:repositoryId,repository:repositoryPath,workflow_sha:commitSHA,workflow_ref:p.workflowRef,
      run_id:'51',run_attempt:'2',event_name:'push'}:
      {project_id:repositoryId,project_path:repositoryPath,job_project_id:repositoryId,job_project_path:repositoryPath,
        ci_config_ref_uri:p.workflowRef,ci_config_sha:commitSHA,pipeline_id:'51',job_id:'62',pipeline_source:'push'}};
  const jwt = (changes={},header={}) => signJwt({...claims,...changes},{kid:'fixture',alg:'RS256',typ:'JWT',...header});
  const bytes = Buffer.from('fixture source\n');
  const blob = createHash('sha1').update('blob '+bytes.length+'\0').update(bytes).digest('hex');
  const content = bytes.toString('base64');
  const tree = 'e'.repeat(40);
  const entry = {mode:'100644',path:'README',type:'blob'};
  const meta = {id:Number(repositoryId),full_name:repositoryPath,path_with_namespace:repositoryPath,archived:false,disabled:false};
  const started_at = new Date(now-10000).toISOString(), end = new Date(now-1000).toISOString();
  const run = gh ? {id:51,head_sha:commitSHA,workflow_id:12,path:workflow,run_attempt:2,event:'push',
    repository:meta,head_repository:meta,status:'completed',conclusion:'success'} :
    {id:51,project_id:Number(repositoryId),sha:commitSHA,status:'success',source:'push'};
  const job = gh ? {id:62,name:gate,run_id:51,head_sha:commitSHA,status:'completed',conclusion:'success',
    started_at,completed_at:end} : {id:62,name:gate,pipeline:run,commit:{id:commitSHA},artifacts_file:{filename:p.artifactName},
    status:'success',started_at,finished_at:end};
  const archive = {id:73,name:p.artifactName,digest:artifactDigest,size_in_bytes:artifact.length,expired:false,
    created_at:new Date(now-2000).toISOString(),workflow_run:{id:51,repository_id:meta.id,head_repository_id:meta.id,head_sha:commitSHA}};
  const base = gh?'https://api.github.com/repos/'+repositoryPath:'https://gitlab.com/api/v4/projects/'+repositoryId;
  const responses = new Map(gh ? [
    ['https://api.github.com/repositories/'+repositoryId,meta],
    [base+'/commits/'+commitSHA,{sha:commitSHA,commit:{tree:{sha:tree}}}],
    [base+'/git/trees/'+tree+'?recursive=1',{sha:tree,truncated:false,tree:[{...entry,sha:blob}]}],
    [base+'/git/blobs/'+blob,{sha:blob,encoding:'base64',size:bytes.length,content:content+'\n'}],
    [base+'/actions/runs/51',run],[base+'/actions/runs/51/attempts/2/jobs?per_page=100',{total_count:1,jobs:[job]}],
    [base+'/actions/artifacts/73',archive]
  ] : [
    [base,meta],[base+'/repository/commits/'+commitSHA,{id:commitSHA}],
    [base+'/repository/tree?ref='+commitSHA+'&recursive=true&per_page=100&page=1',[{...entry,id:blob}]],
    [base+'/repository/files/README?ref='+commitSHA,{file_path:'README',commit_id:commitSHA,blob_id:blob,encoding:'base64',content}],
    [base+'/pipelines/51',run],[base+'/jobs/62',job],[base+'/jobs/62/artifacts',Buffer.from(artifact)]
  ]);
  const policy = {version:POLICY_KIND,operation:'sandbox.verify',componentId,executorKeyId,engineeringPolicyDigest,ciPin:p};
  const host = {tenant,requestId,challenge,rootSourceSha,evidenceSourceSha,minimumRevision:1,trust,policy,oidcKey,
    credentialProvider:async req=>{
      const ci = req.permission === 'ci:read';
      return {provider,repositoryId,token:'disposable-test',expiresAt:now+200000,
        ...gh ? {permissions:ci?{actions:'read'}:{contents:'read'}} : {scopes:ci?['read_api']:['read_api','read_repository']}};
    },
    fetchImpl:async (url,opts)=>{
      if (!responses.has(url) || opts.method !== 'GET' || opts.redirect !== 'error' ||
          opts.headers.Authorization !== 'Bearer disposable-test') throw Error('unexpected provider request');
      const data = responses.get(url);
      return Buffer.isBuffer(data) ? new Response(data) :
        new Response(JSON.stringify(data),{headers:{'content-type':'application/json'}});
    }};
  const acquired = await reconcileTrustedEngineeringEvidence({...engineering,host:{...host,now,policyDigest:engineeringPolicyDigest}});
  if (!acquired.sources) throw Error(acquired.reason);
  const common = {...window,requestId,challenge,nonceId,manifestDigest,evidenceDigest,trustRevision:4,
    operation:policy.operation,policyDigest:digest(POLICY_KIND,policy)};
  const nonce = root(NONCE_KIND,{version:NONCE_KIND,...common});
  const attestation = executor(EXECUTION_KIND,{version:EXECUTION_KIND,...common,componentId,provider,repositoryId,
    repositoryPath,commitSHA,workflowIdentity:p.workflowIdentity,workflowRevision:commitSHA,executionRunId:p.executionRunId,
    executionAttempt:p.executionAttempt,jobId:p.jobId,artifactDigest,sourceArtifactDigest:acquired.sources[0].artifactDigest,
    nonceDigest:digest(NONCE_KIND,nonce.body),ciDigest:digest('sovereign-ci-pin-v1',p)});
  const grant = root(APPROVAL_KIND,{version:APPROVAL_KIND,...window,requestId,nonceId,challenge,operation:policy.operation,
    trustRevision:4,decision:'APPROVE_SANDBOX_VERIFICATION',attestationDigest:digest(EXECUTION_KIND,attestation.body)});
  const ci = {token:jwt(),artifact};
  const request = {nonce,attestation,engineering,ci};
  const envelope = {version:EXCHANGE_KIND,componentId,attestation,nonce,engineering};
  if (revoked) {
    keys.find(k=>k.keyId === revoked).revoked = true;
    host.trust = createTrustStore(snapshot,{minimumRevision:4});
  }
  return {host,request,grant,jwt,run,job,archive,meta,responses,base,envelope,root,executor,snapshot};
}
