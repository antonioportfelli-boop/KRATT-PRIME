import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { verifySourceProvenance } from '../src/source-provenance-gate.mjs';
const load = async path => JSON.parse(await readFile(new URL(path, import.meta.url), 'utf8'));
const inventory = await load('../../../reports/source-of-truth-inventory.json');
const observation = await load('./fixtures/wp01-github-provenance.json');
const policy = {
  "repository": "antonioportfelli-boop/KRATT-PRIME",
  "requiredPullRequests": [
    110,
    111
  ],
  "requiredWorkflows": {
    "ci": "CI",
    "kratt_prime_ci": "KRATT PRIME CI",
    "hardening": "KRATT hardening checks",
    "governed_inference_durability": "Governed inference durability"
  }
};
test('independent pinned observation agrees with registry without granting release authority', () => {
  const result=verifySourceProvenance(inventory,observation,policy);
  assert.equal(result.verdict,'PASS'); assert.deepEqual(result.issues,[]);
  assert.equal(result.authentication,'NOT_VERIFIED'); assert.equal(result.freshness,'NOT_VERIFIED');
  assert.equal(result.release_authorization,'NOT_GRANTED');
});
const cases = [
  ["wrong SHA", (i,s)=>s.runs[0].head_sha="a".repeat(40), "RUN_HEAD_MISMATCH"],
  ["wrong repo", (i,s)=>s.runs[0].repository="other/repo", "RUN_REPOSITORY_MISMATCH"],
  ["wrong head repo", (i,s)=>s.runs[0].head_repository="other/repo", "RUN_REPOSITORY_MISMATCH"],
  ["incomplete", (i,s)=>s.runs[0].status="in_progress", "RUN_NOT_SUCCESSFUL"],
  ["failed", (i,s)=>s.runs[0].conclusion="failure", "RUN_NOT_SUCCESSFUL"],
  ["wrong event", (i,s)=>s.runs[0].event="push", "RUN_WORKFLOW_EVENT_MISMATCH"],
  ["wrong workflow", (i,s)=>s.runs[0].name="Other", "RUN_WORKFLOW_EVENT_MISMATCH"],
  ["missing", (i,s)=>s.runs.shift(), "RUN_MISSING"],
  ["duplicate", (i,s)=>s.runs.push(s.runs[0]), "DUPLICATE_ID"],
  ["stale head", (i,s)=>i.work_items.github_pull_requests.find(x=>x.number===110).head="a".repeat(40), "PR_HEAD_MISMATCH"],
  ["merge receipt", (i,s)=>s.pull_requests[0].merge_commit_sha="a".repeat(40), "MERGE_RECEIPT_MISMATCH"],
  ["missing PR", (i,s)=>s.pull_requests.shift(), "PR_EVIDENCE_MISSING"],
  ["stale main", (i,s)=>s.main.sha="a".repeat(40), "MAIN_BINDING_MISMATCH"],
  ["canonical promotion", (i,s)=>i.policy.permanent_canonical_repository=policy.repository, "CANONICAL_PROMOTION"],
  ["run reuse", (i,s)=>i.work_items.github_pull_requests.find(x=>x.number===110).ci.hardening=i.work_items.github_pull_requests.find(x=>x.number===110).ci.ci, "INVALID_OR_REUSED_RUN"],
  ["PR not merged", (i,s)=>s.pull_requests[0].merged=false, "PR_NOT_MERGED"],
  ["missing scope", (i,s)=>i.repositories.find(x=>x.full_name===policy.repository).write_evidence.latest_merged_prs.pop(), "PR_EVIDENCE_MISSING"],
  ["wrong PR repo", (i,s)=>s.pull_requests[0].base_repository="other/repo", "PR_REPOSITORY_MISMATCH"]
];
for (const [name, mutate, code] of cases) test('denies '+name, () => {
  const i=structuredClone(inventory), s=structuredClone(observation); mutate(i,s);
  const result=verifySourceProvenance(i,s,policy);
  assert.equal(result.verdict,'DENY'); assert.ok(result.issues.some(x=>x.code===code),JSON.stringify(result));
});
test('denies absent policy and malformed observations', () => {
  assert.equal(verifySourceProvenance(inventory,observation,{}).verdict,'DENY');
  assert.equal(verifySourceProvenance(inventory,null,policy).verdict,'DENY');
});
