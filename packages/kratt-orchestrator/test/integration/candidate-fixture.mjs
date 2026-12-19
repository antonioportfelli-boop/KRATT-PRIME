import { syntheticWorkers } from './candidate-workers.mjs';
import { CHECKPOINT } from '../../src/omega/candidate-checkpoint.mjs';
// Ephemeral CIA and OIDC keys, real local Git objects, controlled GitHub HTTP
// responses. No candidate code runs. Only public material crosses worker IPC.
import { createHash, createPublicKey, generateKeyPairSync, randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fixture } from '../../../kratt-core/test/tw4-fixture.mjs';
import { createTrustStore, digest, signStatement } from '../../../kratt-core/src/sovereign-cia-trust.mjs';
import { NONCE_KIND } from '../../../kratt-core/src/sovereign-nonce-ledger.mjs';
import { CANDIDATE_CI_POLICY } from '../../../kratt-core/src/sovereign-candidate-ci-evidence.mjs';
import { createFunctionRegistrySnapshot, validateFunctionGraph } from '../../src/omega/function-graph.mjs';
import { assessIdeaEstimates, IDEA_SCHEMA } from '../../src/omega/five-five-idea.mjs';
import { CANDIDATE_MANIFEST_SCHEMA, validateCandidateManifest } from '../../src/omega/verified-candidate-admission.mjs';
import { POLICY, REBUILD, TESTS, witnessSubject } from '../../src/omega/candidate-evidence.mjs';
import { observeCandidate, measure, jobSubject, OUTPUT, singleModuleArchive } from '../../src/omega/candidate-observation.mjs';
import { APPROVAL } from '../../src/omega/candidate-admission.mjs';

const hash = b => 'sha256:'+createHash('sha256').update(b).digest('hex');
const nowWindow = () => ({issuedAt:Date.now()-1000,expiresAt:Date.now()+90000});

export function hostFor(data,pool) {
  const {p,crf,ciPolicy,registryJson,snapshot,oidc,archive,independent} = data;
  const responses = new Map(data.responses);
  const fetchImpl = async (url,options) => {
    if (!responses.has(url) || options.method !== 'GET' || options.redirect !== 'error') throw Error('UNEXPECTED_URL');
    return Response.json(responses.get(url));
  };
  const credentialProvider = async ({permission})=>({provider:'github',repositoryId:p.ciPin.repositoryId,
    token:'test-credential',expiresAt:Date.now()+60000,
    permissions:permission==='ci:read'?{actions:'read'}:{contents:'read'}});
  return {pool,tenant:p.tenant,minimumEpoch:1,checkpointSourceSha:'4'.repeat(40),
    checkpointKeyId:'ledger-test',readCheckpoint:()=>data.checkpoint,rootSourceSha:p.rootSourceSha,minimumRevision:1,
    trust:createTrustStore(snapshot,{minimumRevision:4}),registry:createFunctionRegistrySnapshot(registryJson),
    readPolicy:()=>p,readCandidateCiPolicy:()=>ciPolicy,oidcKey:{...oidc,publicKey:createPublicKey(oidc.publicKey)},credentialProvider,fetchImpl,
    readArchive:async()=>archive,readIndependentEvidence:async()=>independent,
    readSource:()=>({...crf,fetchImpl,credentialProvider})};
}

export async function makeFixture(t,verificationRequirements=['source'],runWorkers=false) {
  const f = await fixture();
  const {tenant,rootSourceSha} = f.host, componentId = 'kratt-prime';
  const {releaseManifest:manifest,approval,identities} = f.request.engineering;
  const ciPin = structuredClone(f.host.policy.ciPin);
  const checkout = mkdtempSync(join(tmpdir(),'candidate-'));
  t.after(()=>rmSync(checkout,{recursive:true,force:true}));
  const git = (...args)=>execFileSync('git',['-C',checkout,...args],{encoding:'utf8'}).trim();
  git('init','-q');
  git('remote','add','origin','https://github.com/'+ciPin.repositoryPath+'.git');
  const files = {'source.mjs':'export const value = 42;\n','package-lock.json':'{"lockfileVersion":3}\n'};
  for (const [file,content] of Object.entries(files)) writeFileSync(join(checkout,file),content);
  git('add','.');
  git('-c','user.name=Test','-c','user.email=test@example.invalid','commit','-qm','sandbox inputs');
  const commit = git('rev-parse','HEAD'), tree = git('rev-parse','HEAD^{tree}');
  ciPin.commitSHA = ciPin.workflowRevision = commit;
  f.meta.fork = false;
  f.run.head_sha = f.job.head_sha = f.archive.workflow_run.head_sha = commit;
  const token = f.jwt({sha:commit,workflow_sha:commit,runner_environment:'github-hosted'});
  const output = Buffer.from(files['source.mjs']);
  const archive = singleModuleArchive('source.mjs',output);
  f.archive.size_in_bytes = archive.length;
  ciPin.artifactDigest = f.archive.digest = measure(archive);
  f.responses.set(f.base+'/commits/'+commit,{sha:commit,commit:{tree:{sha:tree}}});
  const entries = [];
  for (const [path,content] of Object.entries(files)) {
    const sha = git('rev-parse','HEAD:'+path);
    entries.push({type:'blob',mode:'100644',path,sha});
    f.responses.set(f.base+'/git/blobs/'+sha,{sha,size:content.length,encoding:'base64',
      content:Buffer.from(content).toString('base64')});
  }
  f.responses.set(f.base+'/git/trees/'+tree+'?recursive=1',{sha:tree,tree:entries,truncated:false});
  const selected = manifest.components.find(c=>c.id===componentId);
  selected.selected.sha = selected.candidates[0].sha = commit;
  const releaseDigest = digest('crf-release',manifest);
  const crf = {checkout,manifest,componentId,
    approval:f.root('crf-release-approval',{...approval.body,manifestDigest:releaseDigest}),
    identityStatement:f.root('crf-repository-identity-v2',{...identities[0].body,commitSHA:commit,manifestDigest:releaseDigest})};
  const port = {id:'out',type:'int',semanticType:'count',unit:'item',contractVersion:1};
  const resourceRequirements = {workUnits:1,memoryMiB:1};
  const entry = {functionId:'source',functionVersion:1,provider:'github',repositoryId:ciPin.repositoryId,
    repositoryCanonicalName:ciPin.repositoryPath,commitSha:commit,treeHash:tree,moduleRelativePath:'source.mjs',
    exportName:'value',moduleSourceDigest:hash(files['source.mjs']),verificationRequirements,
    inputPorts:[],outputPorts:[port],resourceRequirements};
  const registryJson = JSON.stringify({schema:'kratt-function-registry/v1',entries:[entry]});
  const registry = createFunctionRegistrySnapshot(registryJson);
  const {entryDigest,...descriptor} = registry.descriptors[0];
  const graphJson = JSON.stringify({schema:'kratt-function-graph/v1',graphVersion:1,
    registrySnapshotDigest:registry.snapshotDigest,declaredInputs:[],requiredRoots:['root'],optionalNodes:[],
    requiredOutputs:[{...port,sourceNode:'root',sourceOutput:'out'}],
    nodes:[{id:'root',...descriptor,registryEntryDigest:entryDigest,inputPorts:[],outputPorts:[port],
      resourceRequirements,evidenceReferences:[]}],edges:[],resourceBudget:resourceRequirements,provenanceReferences:[]});
  const graph = validateFunctionGraph(graphJson,registry);
  const baseline = {goalAlignment:1,reliability:1,timeMs:10,complexity:1,resources:1};
  const estimateJson = JSON.stringify({schema:IDEA_SCHEMA,objective:{id:'example',version:1,
    weights:{timeMs:1,complexity:0,resources:0},minimumGoalAlignment:1,minimumReliability:1,
    maximumCosts:{timeMs:20,complexity:1,resources:1}},baseline,
    candidates:[{id:'faster',metrics:{...baseline,timeMs:5}}]});
  const p = {tenant,revision:7,registryRevision:3,registryDigest:registry.snapshotDigest,trustRevision:4,componentId,
    rootSourceSha,builderSourceSha:'d'.repeat(40),reviewerSourceSha:'f'.repeat(40),releaseDigest,isFork:false,
    lockDigest:hash(files['package-lock.json']),sourceTree:tree,ciPin,recipeDigest:hash('fixture build'),
    suites:[{id:'integration',count:3}]};
  const requiredTestIdentifiers = ['source-lock','export-value','no-dispatch'];
  let observation = {suite:Buffer.from('fixture suite'),harness:Buffer.from('fixture harness'),
    testCommand:Buffer.from('node --test'),environment:Buffer.from('fixture linux'),
    resolvedDependencies:Buffer.from('[]'),toolchain:Buffer.from(process.version),
    buildLog:Buffer.from('fixture build log'),testLog:Buffer.from('fixture test log'),recipe:Buffer.from('fixture build'),
    lock:Buffer.from(files['package-lock.json']),output,suiteRevision:'1'.repeat(40),runner:'github-hosted',
    buildExit:0,testExit:0,buildIsolation:'isolated',testIsolation:'isolated',testArtifact:archive,
    result:Buffer.from(JSON.stringify({artifactDigest:ciPin.artifactDigest,
      cases:requiredTestIdentifiers.map(id=>({id,outcome:'PASS'}))}))};
  if (runWorkers) {
    observation=syntheticWorkers(checkout,archive,observation);
    p.recipeDigest=measure(observation.recipe);
  }
  p.assurance = {suiteDigest:measure(observation.suite),trustedHarnessDigest:measure(observation.harness),
    testCommandDigest:measure(observation.testCommand),environmentDigest:measure(observation.environment),
    resolvedDependenciesDigest:measure(observation.resolvedDependencies),toolchainDigest:measure(observation.toolchain),
    suiteRevision:observation.suiteRevision,runner:'github-hosted',requiredTestIdentifiers,
    registryId:'test-registry',audience:'test-admission',ledgerId:'test-journal',
    observerSourceSha:'2'.repeat(40),issuerSourceSha:'3'.repeat(40),approvalKeyId:'human-fixture',nonceKeyId:'root',
    contract:{format:'esm-const-safe-int',path:'source.mjs',name:'value',version:1,resolution:'direct-file',
      interfaceDigest:descriptor.contractDigest,caseId:'export-value'}};
  const observed = observeCandidate(p,{...entry,entryDigest,contractDigest:descriptor.contractDigest},archive,observation);
  const policyDigest = digest(POLICY,p);
  const report = {observed,runId:ciPin.executionRunId,attempt:ciPin.executionAttempt,jobId:ciPin.jobId,sourceCommit:commit,
    artifactDigest:ciPin.artifactDigest,suites:[{id:'integration',passed:3,failed:0,skipped:0,cancelled:0}]};
  const reportDigest = digest('candidate-test-report-v1',report);
  const manifestJson = JSON.stringify({schema:CANDIDATE_MANIFEST_SCHEMA,candidateId:'faster',candidateVersion:1,
    objectiveId:'example',objectiveVersion:1,estimateReceiptDigest:assessIdeaEstimates(estimateJson).receiptDigest,
    graphDigest:graph.graphDigest,registrySnapshotDigest:p.registryDigest,sourceRepositoryPins:graph.sourcePins,
    buildEvidenceReferences:[ciPin.artifactDigest],testEvidenceReferences:[reportDigest],
    dependencyManifestDigest:p.lockDigest,policyDigest,tenantIdentity:tenant,
    creationTimestamp:Date.now()-2000,expiryTimestamp:Date.now()+90000});
  const candidate = {manifestJson,estimateJson,graphJson};
  const {candidateManifestDigest} = validateCandidateManifest(manifestJson,{graphJson,estimateJson,hostRegistry:registry,
    tenantIdentity:tenant,policyDigest,now:Date.now()});
  const ciPolicy = {schema:CANDIDATE_CI_POLICY,tenantIdentity:tenant,revision:p.revision,candidateManifestDigest,
    sourceTree:tree,expiresAt:Date.now()+90000,ciPin:structuredClone(ciPin)};
  const subjectDigest = witnessSubject(candidateManifestDigest,policyDigest,reportDigest);
  function witness(kind,component,sourceSha,subjectDigestOverride=subjectDigest) {
    const pair = generateKeyPairSync('ed25519'), keyId = component+'-witness';
    f.snapshot.keys.push({keyId,component,sourceSha,tenant,revoked:false,notBefore:Date.now()-60000,
      notAfter:Date.now()+180000,publicKeyPem:pair.publicKey.export({type:'spki',format:'pem'})});
    return signStatement(kind,{keyId,tenant,subjectDigest:subjectDigestOverride,...nowWindow()},pair.privateKey);
  }
  function testSigner(component,keyId,sourceSha) {
    const pair = generateKeyPairSync('ed25519');
    f.snapshot.keys.push({keyId,component,sourceSha,tenant,revoked:false,notBefore:Date.now()-60000,
      notAfter:Date.now()+180000,publicKeyPem:pair.publicKey.export({type:'spki',format:'pem'})});
    return (kind,body)=>signStatement(kind,{...body,keyId},pair.privateKey);
  }
  const human = testSigner('ARHIDEKT',p.assurance.approvalKeyId,rootSourceSha);
  const issuer = testSigner('omega','receipt-fixture',p.assurance.issuerSourceSha);
  const checkpoint=testSigner('toepaera','ledger-test','4'.repeat(40))(CHECKPOINT,{
    tenant,ledgerId:p.assurance.ledgerId,epoch:1,lastSequence:0,chainHead:'sha256:'+'0'.repeat(64),
    nonceCommitment:digest('candidate-consumed-v1',[]),...nowWindow()});
  const independent = {bytes:archive,report,observation,
    job:witness(OUTPUT,'toepaera',p.assurance.observerSourceSha,jobSubject(p)),
    build:witness(REBUILD,'genesis',p.builderSourceSha),test:witness(TESTS,'rastik',p.reviewerSourceSha)};
  const data = {checkpoint,crf,ciPolicy,p,registryJson,oidc:{...f.host.oidcKey,publicKey:f.host.oidcKey.publicKey.export({format:'pem',type:'spki'})},snapshot:f.snapshot,
    archive:{token,artifact:archive},independent,responses:[...f.responses]};
  function grant(binding,changes={}) {
    const random = randomBytes(32).toString('hex');
    const nonce = f.root(NONCE_KIND,{version:NONCE_KIND,...binding,requestId:'req-'+random,
      nonceId:'n-'+random,challenge:random,...nowWindow(),...changes});
    const {issuedAt,expiresAt} = nonce.body;
    const approval = human(APPROVAL,{tenant,nonceDigest:digest(NONCE_KIND,nonce.body),
      decision:'APPROVE_CANDIDATE_ADMISSION',issuedAt,expiresAt});
    return {nonce,approval};
  }
  return {data,candidate,grant,human,issuer,root:f.root,executor:f.executor,host:hostFor(data)};
}
