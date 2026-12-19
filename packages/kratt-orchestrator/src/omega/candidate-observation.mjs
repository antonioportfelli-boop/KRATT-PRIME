import { createHash } from 'node:crypto';
import { crc32 } from 'node:zlib';
import { digest, exact, isDigest, isId, isSha } from '../../../kratt-core/src/sovereign-cia-trust.mjs';

const requireEvidence = ok => { if (!ok) throw Error('CANDIDATE_OBSERVATION_INVALID'); };
const bytes = b => {
  requireEvidence(b instanceof Uint8Array && b.length > 0 && b.length <= 4*1024*1024 &&
    !(b.buffer instanceof SharedArrayBuffer));
  return Buffer.from(b);
};
export const measure = b => 'sha256:'+createHash('sha256').update(bytes(b)).digest('hex');
export const OUTPUT = 'candidate-job-output-v1';
const same = (x,y) => digest('candidate-comparison-v1',x) === digest('candidate-comparison-v1',y);

// One canonical ZIP STORE member. Rebuild from the observed bytes instead of
// extracting an untrusted archive. Reject aliases, hidden members and trailers.
export function singleModuleArchive(path,content) {
  requireEvidence(/^[A-Za-z0-9_-]+\.mjs$/.test(path) && path.length <= 128);
  const file = bytes(content), name = Buffer.from(path);
  const shared = Buffer.alloc(26);
  shared.writeUInt16LE(20,0);
  shared.writeUInt16LE(33,8); // 1980-01-01
  shared.writeUInt32LE(crc32(file),10);
  shared.writeUInt32LE(file.length,14);
  shared.writeUInt32LE(file.length,18);
  shared.writeUInt16LE(name.length,22);
  const local = Buffer.concat([Buffer.from('504b0304','hex'),shared,name,file]);
  const central = Buffer.concat([Buffer.from('504b01021400','hex'),shared,Buffer.alloc(14),name]);
  const trailer = Buffer.from('504b0506000000000100010000000000000000000000','hex');
  trailer.writeUInt32LE(central.length,12);
  trailer.writeUInt32LE(local.length,16);
  return Buffer.concat([local,central,trailer]);
}

export function validateDeclaredExport(entry,contract) {
  requireEvidence(exact(contract,['format','path','name','version','resolution','interfaceDigest','caseId']) &&
    contract.format === 'esm-const-safe-int' && contract.version === 1 &&
    contract.resolution === 'direct-file' && entry.moduleRelativePath === contract.path &&
    entry.exportName === contract.name && entry.contractDigest === contract.interfaceDigest &&
    isDigest(contract.interfaceDigest) && isId(contract.caseId));
  return 'DECLARED_EXPORT';
}

export function verifyExportSurface(entry,contract,output,archive) {
  validateDeclaredExport(entry,contract);
  const file = bytes(output);
  requireEvidence(measure(file) === entry.moduleSourceDigest &&
    singleModuleArchive(contract.path,file).equals(bytes(archive)));
  // Closed grammar for a direct .mjs file. No imports, re-exports, expressions,
  // package resolution, code loading or evaluation on the verifier.
  const text = new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(file);
  const match = /^export const ([A-Za-z_$][A-Za-z0-9_$]*) = (-?(?:0|[1-9][0-9]{0,15}));\n?$/.exec(text);
  requireEvidence(match && match[0] === text && match[1] === contract.name &&
    !/^(?:await|break|case|catch|class|const|continue|debugger|default|delete|do|else|enum|export|extends|false|finally|for|function|if|implements|import|in|instanceof|interface|let|new|null|package|private|protected|public|return|static|super|switch|this|throw|true|try|typeof|var|void|while|with|yield|arguments|eval)$/.test(match[1]) &&
    Number.isSafeInteger(Number(match[2])) && String(Number(match[2])) === match[2]);
  return 'STRUCTURAL_EXPORT_VERIFIED';
}

export function verifyModuleConformance(required,results,contract,artifactDigest) {
  requireEvidence(exact(results,['artifactDigest','cases']) && results.artifactDigest === artifactDigest &&
    Array.isArray(required) && required.length > 0 && required.length <= 512 &&
    required.every(isId) && new Set(required).size === required.length && required.includes(contract.caseId) &&
    Array.isArray(results.cases) && results.cases.length === required.length);
  const ids = [];
  for (const [i,c] of results.cases.entries()) {
    requireEvidence(exact(c,['id','outcome']) && c.id === required[i] && c.outcome === 'PASS');
    ids.push(c.id);
  }
  return ids;
}

const pins = ['suiteDigest','trustedHarnessDigest','testCommandDigest','environmentDigest',
  'resolvedDependenciesDigest','toolchainDigest'];
export function validateObservationPolicy(p) {
  const x = p.assurance;
  requireEvidence(exact(x,[...pins,'suiteRevision','runner','requiredTestIdentifiers','contract',
    'registryId','audience','observerSourceSha','issuerSourceSha','approvalKeyId','nonceKeyId','ledgerId']) &&
    pins.every(k=>isDigest(x[k])) && [x.suiteRevision,x.observerSourceSha,x.issuerSourceSha].every(isSha) &&
    [x.registryId,x.audience,x.approvalKeyId,x.nonceKeyId,x.ledgerId].every(isId) && x.ledgerId.length<=96 &&
    x.nonceKeyId !== x.approvalKeyId && x.runner === 'github-hosted' &&
    new Set([p.rootSourceSha,p.builderSourceSha,p.reviewerSourceSha,p.ciPin.commitSHA,
      x.observerSourceSha,x.issuerSourceSha]).size === 6 &&
    p.suites.length === 1 && p.suites[0].count === x.requiredTestIdentifiers.length);
}

export function jobSubject(p) {
  const c = p.ciPin;
  return digest(OUTPUT,{tenant:p.tenant,repositoryId:c.repositoryId,source:c.commitSHA,
    workflow:c.workflowRef,revision:c.workflowRevision,run:c.executionRunId,attempt:c.executionAttempt,
    job:c.jobId,artifact:c.artifactId,artifactDigest:c.artifactDigest});
}

// Host-only adapter for observations retrieved from separate isolated workers.
// Derive commitments from bytes, not from request fields. No signing interface.
export function observeCandidate(p,entry,archive,o) {
  validateObservationPolicy(p);
  const x = p.assurance;
  requireEvidence(exact(o,['suite','harness','testCommand','environment','resolvedDependencies','toolchain',
    'buildLog','testLog','recipe','lock','result','output','suiteRevision','runner','buildExit','testExit',
    'buildIsolation','testIsolation','testArtifact']) &&
    o.buildIsolation === 'isolated' && o.testIsolation === 'isolated' && o.runner === x.runner &&
    o.suiteRevision === x.suiteRevision && o.buildExit === 0 && o.testExit === 0 &&
    measure(o.recipe) === p.recipeDigest && measure(o.lock) === p.lockDigest &&
    measure(archive) === p.ciPin.artifactDigest && measure(o.testArtifact) === p.ciPin.artifactDigest);
  for (const key of ['suite','testCommand','environment','resolvedDependencies','toolchain'])
    requireEvidence(measure(o[key]) === x[key+'Digest']);
  requireEvidence(measure(o.harness) === x.trustedHarnessDigest);
  const structural = verifyExportSurface(entry,x.contract,o.output,archive);
  const result = bytes(o.result);
  const parsed = JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(result));
  requireEvidence(Buffer.from(JSON.stringify(parsed)).equals(result));
  const executedTestIdentifiers = verifyModuleConformance(x.requiredTestIdentifiers,parsed,x.contract,p.ciPin.artifactDigest);
  return Object.freeze({structural,executedTestIdentifiers,artifactDigest:p.ciPin.artifactDigest,
    moduleDigest:measure(o.output),resultArtifactDigest:measure(result),testLogDigest:measure(o.testLog),
    buildLogDigest:measure(o.buildLog),policyMeasurement:digest('candidate-measurement-policy-v1',x),
    registryEntry:entry.entryDigest,sourceTree:p.sourceTree,repository:p.ciPin.repositoryPath,
    lockDigest:p.lockDigest,recipeDigest:p.recipeDigest,jobOutput:jobSubject(p)});
}

// The run archive and the authenticated job observation are distinct facts.
export function verifyContractTestAttestation(p,entry,independent,host,now) {
  const {bytes:archive,observation,job,report,build,test} = independent;
  const observed = observeCandidate(p,entry,archive,observation);
  requireEvidence(same(report.observed,observed) &&
    exact(job.body,['keyId','tenant','subjectDigest','issuedAt','expiresAt']) &&
    job.body.tenant === p.tenant && job.body.subjectDigest === observed.jobOutput &&
    host.trust.verify(OUTPUT,job,{tenant:p.tenant,component:'toepaera',sourceSha:p.assurance.observerSourceSha,now}) === true &&
    new Set([build.body.keyId,test.body.keyId,job.body.keyId,p.assurance.approvalKeyId,p.assurance.nonceKeyId]).size === 5);
  return digest('candidate-export-contract-v1',{contract:p.assurance.contract,observed,
    test,build,job,stage:'BEHAVIORAL_CONFORMANCE_VERIFIED',executionAuthority:'NONE'});
}
