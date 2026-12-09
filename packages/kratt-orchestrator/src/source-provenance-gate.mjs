// WP-01: offline registry/observation consistency. No network, credentials, writes or authority.
export function verifySourceProvenance(inventory, observation, policy) {
  // Pure offline consistency check; the caller must establish authenticity and freshness.
  const issues = [];
  const deny = (code, subject) => issues.push({code, subject});
  const sha = value => typeof value === 'string' && /^[a-f0-9]{40}$/.test(value);
  const id = value => Number.isSafeInteger(value) && value > 0;
  const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
  const timestamp = value => typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/.test(value) && Number.isFinite(Date.parse(value));
  const result = () => ({schema:'3xtrinity.offline-provenance-result.v1', verdict:issues.length ? 'DENY' : 'PASS', scope:'OFFLINE_OBSERVATION_CONSISTENCY_ONLY', authentication:'NOT_VERIFIED', freshness:'NOT_VERIFIED', release_authorization:'NOT_GRANTED', issues});
  const index = (list, key, subject) => {
    const map = new Map();
    if (!Array.isArray(list)) { deny('MISSING_LIST',subject); return map; }
    for (const item of list) {
      if (!object(item) || !id(item[key])) { deny('INVALID_ID',subject); continue; }
      if (map.has(item[key])) deny('DUPLICATE_ID',subject);
      else map.set(item[key],item);
    }
    return map;
  };
  if (!object(policy) || typeof policy.repository !== 'string' ||
      !/^[\w.-]+\/[\w.-]+$/.test(policy.repository) ||
      !Array.isArray(policy.requiredPullRequests) || !policy.requiredPullRequests.length ||
      !policy.requiredPullRequests.every(id) ||
      new Set(policy.requiredPullRequests).size !== policy.requiredPullRequests.length ||
      !object(policy.requiredWorkflows) || !Object.keys(policy.requiredWorkflows).length ||
      !Object.values(policy.requiredWorkflows).every(x=>typeof x==='string' && x.length>0) ||
      new Set(Object.values(policy.requiredWorkflows)).size !== Object.keys(policy.requiredWorkflows).length) {
    deny('INVALID_POLICY','policy'); return result();
  }
  if (!object(inventory) || inventory.schema_version !== '3xtrinity.source-of-truth-inventory.v1' ||
      !object(observation) || observation.schema !== '3xtrinity.github-provenance-observation.v1') {
    deny('INVALID_SCHEMA','input'); return result();
  }
  if (observation.repository !== policy.repository) deny('REPOSITORY_MISMATCH','observation');
  if (inventory.policy?.permanent_canonical_repository !== null || inventory.policy?.decision !== 'NOT_DECLARED') deny('CANONICAL_PROMOTION','inventory');
  const repositories = Array.isArray(inventory.repositories) ? inventory.repositories.filter(x=>x?.full_name===policy.repository) : [];
  if (repositories.length!==1) { deny('REPOSITORY_MISMATCH','inventory'); return result(); }
  const repository = repositories[0];
  const records = index(inventory.work_items?.github_pull_requests,'number','registry.prs');
  const receipts = index(repository.write_evidence?.latest_merged_prs,'number','registry.receipts');
  const observed = index(observation.pull_requests,'number','observation.prs');
  const runs = index(observation.runs,'id','observation.runs');
  const used = new Set();
  const checkRun = (runId,name,head,event,subject) => {
    if (!id(runId) || used.has(runId)) { deny('INVALID_OR_REUSED_RUN',subject); return; }
    used.add(runId);
    const run = runs.get(runId);
    if (!run) { deny('RUN_MISSING',subject); return; }
    if (run.repository!==policy.repository || run.head_repository!==policy.repository) deny('RUN_REPOSITORY_MISMATCH',subject);
    if (!sha(head) || run.head_sha!==head) deny('RUN_HEAD_MISMATCH',subject);
    if (run.name!==name || run.event!==event) deny('RUN_WORKFLOW_EVENT_MISMATCH',subject);
    if (run.status!=='completed' || run.conclusion!=='success' || !id(run.run_attempt)) deny('RUN_NOT_SUCCESSFUL',subject);
  };
  for (const number of policy.requiredPullRequests) {
    const subject = `pr:${number}`;
    const record = records.get(number), receipt = receipts.get(number), actual = observed.get(number);
    if (!record || !receipt || !actual) { deny('PR_EVIDENCE_MISSING',subject); continue; }
    if (actual.base_repository!==policy.repository || actual.head_repository!==policy.repository) deny('PR_REPOSITORY_MISMATCH',subject);
    if (record.state!=='CLOSED' || record.merged!==true || record.draft!==false ||
        actual.state!=='closed' || actual.merged!==true || actual.draft!==false) deny('PR_NOT_MERGED',subject);
    if (!sha(actual.head_sha) || record.head!==actual.head_sha || receipt.head_sha!==actual.head_sha ||
        record.ci?.head_sha!==actual.head_sha) deny('PR_HEAD_MISMATCH',subject);
    if (!sha(actual.merge_commit_sha) || record.merge_commit_sha!==actual.merge_commit_sha ||
        receipt.merge_commit!==actual.merge_commit_sha || !timestamp(actual.merged_at) ||
        record.merged_at!==actual.merged_at || receipt.merged_at!==actual.merged_at) deny('MERGE_RECEIPT_MISMATCH',subject);
    if (record.ci?.event!=='pull_request' || record.ci?.all!=='SUCCESS') deny('CI_CLAIM_INVALID',subject);
    for (const [key,name] of Object.entries(policy.requiredWorkflows)) checkRun(record.ci?.[key],name,actual.head_sha,'pull_request',`${subject}:${key}`);
  }
  // Reject receipt entries omitted from the explicitly selected scope, not unrelated historical PR records.
  if (receipts.size!==policy.requiredPullRequests.length || observed.size!==policy.requiredPullRequests.length) deny('PR_SCOPE_MISMATCH','scope');
  const main=inventory.work_items?.current_personal_main, actualMain=observation.main;
  if (repository.default_branch!=='main' || main?.branch!=='main' || actualMain?.branch!=='main' ||
      !sha(actualMain?.sha) || main?.sha!==actualMain?.sha || repository.observed_head!==actualMain?.sha ||
      main?.push_ci?.head_sha!==actualMain?.sha || main?.push_ci?.event!=='push' ||
      main?.push_ci?.conclusion!=='success') deny('MAIN_BINDING_MISMATCH','main');
  checkRun(main?.push_ci?.run_id,'CI',actualMain?.sha,'push','main:ci');
  if (runs.size!==used.size) deny('RUN_SCOPE_MISMATCH','scope');
  return result();
}
