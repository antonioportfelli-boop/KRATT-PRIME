import { createHash, verify } from 'node:crypto';
import { exact, isDigest, isSha, isTime } from './sovereign-cia-trust.mjs';
import { boundedProviderBytes, getProviderJson } from './sovereign-crf-source-acquisition.mjs';

const issuers = Object.freeze({
  github:'https://token.actions.githubusercontent.com',
  gitlab:'https://gitlab.com'
});
const limit = 16 * 1024 * 1024;
const fields = ['provider','repositoryId','repositoryPath','commitSHA','workflowIdentity','workflowRevision',
  'workflowRef','executionRunId','executionAttempt','jobId','jobName','event','artifactId','artifactName',
  'artifactDigest','subject','audience'];
const id = s => typeof s === 'string' && /^[1-9][0-9]{0,18}$/.test(s);
const label = s => typeof s === 'string' && /^[ -~]{1,512}$/.test(s) && !!s.trim();
const hash = bytes => 'sha256:'+createHash('sha256').update(bytes).digest('hex');
function requireMatch(condition) { if (!condition) throw Error('CI_MISMATCH'); }
function sameId(actual,expected) {
  return (typeof actual === 'string' || Number.isSafeInteger(actual)) && String(actual) === expected;
}

// Pin the provider, path, caller-selected audience and subject independently of JWT contents.
// GitLab identifies each job retry with a new job ID, not a GitHub-style attempt ordinal.
export function validCiPin(p) {
  if (!exact(p,fields) || !['github','gitlab'].includes(p.provider) ||
      ![p.repositoryId,p.executionRunId,p.executionAttempt,p.jobId,p.artifactId].every(id) ||
      ![p.workflowRef,p.jobName,p.event,p.artifactName,p.subject,p.audience,p.repositoryPath].every(label) ||
      !isSha(p.commitSHA) || p.workflowRevision !== p.commitSHA || !isDigest(p.artifactDigest) ||
      !/^[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)+$/.test(p.repositoryPath) ||
      p.repositoryPath.split('/').some(x=>x==='.' || x==='..')) return false;
  if (p.provider === 'github') {
    return id(p.workflowIdentity) && p.repositoryPath.split('/').length === 2 &&
      p.workflowRef.startsWith(p.repositoryPath+'/.github/workflows/') &&
      /^[A-Za-z0-9_.-]+\.ya?ml@refs\/(heads|tags|pull)\/.+$/.test(p.workflowRef.split('/.github/workflows/')[1]);
  }
  return p.workflowIdentity === '.gitlab-ci.yml' &&
    p.workflowRef.startsWith('gitlab.com/'+p.repositoryPath+'//.gitlab-ci.yml@refs/') &&
    p.executionAttempt === p.jobId && p.artifactId === p.jobId;
}

function decode(segment) {
  requireMatch(/^[A-Za-z0-9_-]+$/.test(segment));
  const bytes = Buffer.from(segment,'base64url');
  requireMatch(bytes.toString('base64url') === segment);
  return bytes;
}
const parse = segment => JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(decode(segment)));
function identity(token,p,key,now,requiredRunner) {
  requireMatch(typeof token === 'string' && token.length <= 16384 && isTime(now));
  const parts = token.split('.');
  requireMatch(parts.length === 3);
  const header = parse(parts[0]);
  // No key discovery from jku, jwk, x5u or other untrusted header parameters.
  requireMatch((exact(header,['alg','kid','typ']) && header.typ === 'JWT' || exact(header,['alg','kid']) ||
    exact(header,['alg','kid','typ','x5t']) && header.typ === 'JWT' && label(header.x5t)) &&
    header.alg === 'RS256' && label(header.kid) && header.kid === key.kid && key.revoked === false &&
    key.issuer === issuers[p.provider] && key.publicKey.type === 'public' &&
    key.publicKey.asymmetricKeyType === 'rsa' && key.publicKey.asymmetricKeyDetails.modulusLength >= 2048 &&
    verify('RSA-SHA256',Buffer.from(parts[0]+'.'+parts[1]),key.publicKey,decode(parts[2])));
  const c = parse(parts[1]);
  requireMatch(c.iss === key.issuer && c.sub === p.subject && c.aud === p.audience && label(c.jti) &&
    [c.iat,c.exp,c.nbf].every(isTime) && c.nbf <= c.iat && c.iat*1000 <= now && now < c.exp*1000 &&
    c.exp-c.iat <= 600 && c.sha === p.commitSHA);
  if (p.provider === 'github') {
    if (requiredRunner !== undefined) {
      // This profile supports a direct workflow only. A reusable job needs
      // independently pinned job_workflow_ref and job_workflow_sha.
      requireMatch(requiredRunner === 'github-hosted' && c.runner_environment === requiredRunner &&
        !Object.hasOwn(c,'job_workflow_ref') && !Object.hasOwn(c,'job_workflow_sha'));
    }
    requireMatch(c.repository === p.repositoryPath && c.repository_id === p.repositoryId &&
      c.workflow_sha === p.workflowRevision && c.workflow_ref === p.workflowRef &&
      c.run_id === p.executionRunId && c.run_attempt === p.executionAttempt && c.event_name === p.event);
  } else {
    requireMatch(c.project_id === p.repositoryId && c.project_path === p.repositoryPath &&
      c.job_project_id === p.repositoryId && c.job_project_path === p.repositoryPath &&
      c.ci_config_sha === p.workflowRevision && c.ci_config_ref_uri === p.workflowRef &&
      c.pipeline_id === p.executionRunId && c.job_id === p.jobId && c.pipeline_source === p.event);
  }
  return {issuedAt:c.iat*1000,expiresAt:c.exp*1000};
}

async function reader(p,host) {
  const grant = await host.credentialProvider(Object.freeze({provider:p.provider,repositoryId:p.repositoryId,
    repositoryPath:p.provider+'.com/'+p.repositoryPath,permission:'ci:read'}));
  const {token,expiresAt} = grant;
  requireMatch(grant.provider === p.provider && sameId(grant.repositoryId,p.repositoryId) &&
    typeof token === 'string' && /^[!-~]{8,4096}$/.test(token) && isTime(expiresAt) &&
    (p.provider === 'github' ? exact(grant.permissions,['actions']) && grant.permissions.actions === 'read'
      : Array.isArray(grant.scopes) && grant.scopes.length === 1 && grant.scopes[0] === 'read_api'));
  const base = p.provider === 'github' ? 'https://api.github.com/repos/'+p.repositoryPath :
    'https://gitlab.com/api/v4/projects/'+p.repositoryId;
  const get = (url,options) => {
    requireMatch(Date.now() < expiresAt && (url.startsWith(base) ||
      p.provider === 'github' && url === 'https://api.github.com/repositories/'+p.repositoryId) && options.method === 'GET');
    return (host.fetchImpl ?? globalThis.fetch)(url,{...options,redirect:'error',signal:AbortSignal.timeout(10000)});
  };
  return {
    json: path => getProviderJson(get,path === '' && p.provider === 'github' ?
      'https://api.github.com/repositories/'+p.repositoryId : base+path,token,p.provider),
    async archive() {
      const r = await get(base+'/jobs/'+p.jobId+'/artifacts',{method:'GET',headers:{Authorization:'Bearer '+token}});
      requireMatch(r.status === 200 && !r.redirected);
      return boundedProviderBytes(r,limit);
    }
  };
}

async function githubRun(p,api,sourceTree) {
  const repo = await api.json('');
  const path = '/actions/runs/'+p.executionRunId;
  const r = await api.json(path);
  requireMatch(sameId(repo.id,p.repositoryId) && repo.full_name === p.repositoryPath &&
    !repo.archived && !repo.disabled && sameId(r.repository.id,p.repositoryId) &&
    sameId(r.head_repository.id,p.repositoryId) && sameId(r.id,p.executionRunId) &&
    r.head_sha === p.commitSHA && sameId(r.workflow_id,p.workflowIdentity) && r.event === p.event &&
    r.path === p.workflowRef.slice(p.repositoryPath.length+1).split('@')[0] &&
    sameId(r.run_attempt,p.executionAttempt) && r.status === 'completed' && r.conclusion === 'success');
  if (sourceTree !== undefined) {
    const commit = await api.json('/commits/'+p.commitSHA);
    requireMatch(commit.sha === p.commitSHA && commit.commit?.tree?.sha === sourceTree);
  }
  const page = await api.json(path+'/attempts/'+p.executionAttempt+'/jobs?per_page=100');
  requireMatch(Array.isArray(page.jobs) && page.jobs.length === page.total_count && page.jobs.length <= 100);
  const jobs = page.jobs.filter(j=>sameId(j.id,p.jobId));
  const j = jobs[0];
  requireMatch(jobs.length === 1 && j.name === p.jobName && sameId(j.run_id,p.executionRunId) &&
    j.head_sha === p.commitSHA && j.status === 'completed' && j.conclusion === 'success');
  return {start:Date.parse(j.started_at),end:Date.parse(j.completed_at)};
}

async function gitlabRun(p,api) {
  const repo = await api.json('');
  const r = await api.json('/pipelines/'+p.executionRunId);
  const j = await api.json('/jobs/'+p.jobId);
  requireMatch(sameId(repo.id,p.repositoryId) && repo.path_with_namespace === p.repositoryPath &&
    !repo.archived && sameId(r.id,p.executionRunId) && sameId(r.project_id,p.repositoryId) &&
    r.sha === p.commitSHA && r.source === p.event && r.status === 'success' &&
    sameId(j.id,p.jobId) && sameId(j.pipeline.id,p.executionRunId) && sameId(j.pipeline.project_id,p.repositoryId) &&
    j.pipeline.sha === p.commitSHA && j.commit.id === p.commitSHA && j.name === p.jobName &&
    j.status === 'success' && j.artifacts_file.filename === p.artifactName);
  return {start:Date.parse(j.started_at),end:Date.parse(j.finished_at)};
}

async function checkArtifact(p,api,local,job) {
  requireMatch(local.digest === p.artifactDigest);
  if (p.provider === 'gitlab') {
    requireMatch(hash(await api.archive()) === local.digest);
    return;
  }
  const a = await api.json('/actions/artifacts/'+p.artifactId);
  const created = Date.parse(a.created_at);
  requireMatch(sameId(a.id,p.artifactId) && a.name === p.artifactName && a.digest === local.digest &&
    a.expired === false && a.size_in_bytes === local.size && job.start <= created && created <= job.end &&
    sameId(a.workflow_run.id,p.executionRunId) && sameId(a.workflow_run.repository_id,p.repositoryId) &&
    sameId(a.workflow_run.head_repository_id,p.repositoryId) && a.workflow_run.head_sha === p.commitSHA);
}

// A run observation alone is diagnostic. GitHub signs workflow-level claims,
// so job identity is checked against the authenticated attempt-specific API.
// No token, key material, raw provider error or caller-supplied status escapes.
export async function verifyCiProvenance(input,host) {
  const flags = {apiObserved:false,executionIdentityVerified:false,artifactProvenanceVerified:false,
    workflowExecutionVerified:false,admission:'DENY',productionAdmission:'DENY'};
  try {
    const {artifact,token} = input;
    const p = structuredClone(host.ciPin);
    const key = {...host.oidcKey}, requiredRunner = host.requiredRunner;
    const sourceTree = host.sourceTree;
    requireMatch(validCiPin(p) && (sourceTree === undefined || p.provider === 'github' && isSha(sourceTree)) && artifact instanceof Uint8Array && artifact.byteLength > 0 &&
      artifact.byteLength <= limit && !(artifact.buffer instanceof SharedArrayBuffer));
    const local = {digest:hash(artifact),size:artifact.byteLength};
    const api = await reader(p,host);
    const job = await (p.provider === 'github' ? githubRun : gitlabRun)(p,api,sourceTree);
    flags.apiObserved = true;
    const times = identity(token,p,key,Date.now(),requiredRunner);
    requireMatch(job.start <= times.issuedAt+999 && times.issuedAt <= job.end && job.start <= job.end && job.end <= Date.now()+1000);
    flags.executionIdentityVerified = true;
    await checkArtifact(p,api,local,job);
    requireMatch(Date.now() < times.expiresAt && host.oidcKey.revoked === false &&
      host.oidcKey.publicKey === key.publicKey && host.oidcKey.issuer === key.issuer && host.oidcKey.kid === key.kid);
    return Object.freeze({...flags,...(sourceTree === undefined ? {} : {sourceTree}),status:'WORKFLOW_VERIFIED',artifactProvenanceVerified:true,
      workflowExecutionVerified:true,issuer:key.issuer,expiresAt:times.expiresAt});
  } catch { return Object.freeze({...flags,status:'DENY'}); }
}
