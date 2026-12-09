import { createHash } from 'node:crypto';
import { canonicalizeEvidencePayload, computeEvidenceCardDigest } from '../../kratt-core/src/evidence-integrity.mjs';

export const GRAPH_SCHEMA = '3xt-source-evidence-graph/v1';
export const MIN_RELATIONS = 3000;
const SHA = /^[a-f0-9]{40}$/;
const MAX_FILES = 10000;
const REPOS = {
  'kratt-prime-personal': 'antonioportfelli-boop/KRATT-PRIME',
  'kratt-prime-organization': '3XTRINITY-CORPORATION-AND-SOFTWARE/KRATT-PRIME',
};
const need = (condition, code) => { if (!condition) throw new Error(code); };
const hash = input => createHash('sha256').update(input).digest('hex');
export const sourceNodeId = (kind, ...identity) => kind + ':' + hash(JSON.stringify(identity));
const byId = (a,b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
const validPath = p => typeof p === 'string' && p.length <= 4096 &&
  !p.includes('\0') && p.split('/').every(s => s && s !== '.' && s !== '..');

export function snapshotInventory(input) {
  // Reject getters, holes, symbols, and non-JSON values before cloning.
  need(input !== null && typeof input === 'object' && !Object.hasOwn(input,'contentDigest'), 'INVENTORY_ROOT_DIGEST_DENIED');
  canonicalizeEvidencePayload(input);
  const raw = JSON.stringify(input);
  need(raw.length <= 8_000_000, 'INVENTORY_TOO_LARGE');
  return JSON.parse(raw);
}
export function inventoryDigest(inventory) {
  return hash(JSON.stringify(inventory));
}

/** Compile actual path/blob claims, not inferred imports or runtime dependencies. */
export function buildSourceEvidenceGraph(input) {
  const inventory = snapshotInventory(input);
  need(inventory.schema_version === '3xtrinity.source-of-truth-inventory.v1', 'GRAPH_INVENTORY_SCHEMA');
  need(inventory.policy?.permanent_canonical_repository === null &&
    inventory.policy?.decision === 'NOT_DECLARED', 'GRAPH_CANONICAL_UNDECIDED_REQUIRED');
  const repos = inventory.repositories;
  need(Array.isArray(repos) && repos.length === 2, 'GRAPH_REPOSITORIES');
  for (const [id,name] of Object.entries(REPOS)) {
    const matches = repos.filter(r => r.id === id);
    need(matches.length === 1 && matches[0].full_name === name &&
      SHA.test(matches[0].observed_head ?? ''), 'GRAPH_REPOSITORY_BINDING');
  }
  const p = repos.find(r => r.id === 'kratt-prime-personal');
  const o = repos.find(r => r.id === 'kratt-prime-organization');
  const c = inventory.repository_comparison;
  need([c?.common_files,c?.personal_only_files,c?.organization_only_files].every(Array.isArray), 'GRAPH_PARTITIONS');
  need(c.common_files.length * 2 + c.personal_only_files.length + c.organization_only_files.length <= MAX_FILES, 'GRAPH_FILE_LIMIT');

  const nodes = new Map(), relations = new Map(), paths = new Set();
  const counts = new Map(repos.map(r => [r.id,0]));
  const addNode = (kind, identity, attributes) => {
    const id = sourceNodeId(kind,...identity);
    const node = { id, kind, ...attributes };
    const previous = nodes.get(id);
    need(!previous || JSON.stringify(previous) === JSON.stringify(node), 'GRAPH_NODE_COLLISION');
    nodes.set(id,node);
    return id;
  };
  const link = (kind, from, to) => {
    const id = sourceNodeId('relation',kind,from,to);
    need(!relations.has(id), 'GRAPH_DUPLICATE_RELATION');
    relations.set(id,{id,kind,from,to});
  };
  const snapshots = new Map(repos.map(r => [r.id,addNode('snapshot',[r.full_name,r.observed_head],
    {repository:r.full_name,revision:r.observed_head})]));
  const claimPath = path => {
    need(validPath(path) && !paths.has(path), 'GRAPH_INVALID_OR_DUPLICATE_PATH');
    paths.add(path);
    return addNode('path',[path],{path});
  };
  function occurrence(repo, path, sha, pathId) {
    need(SHA.test(sha ?? ''), 'GRAPH_BLOB_SHA');
    const snapshot = snapshots.get(repo.id);
    const file = addNode('occurrence',[repo.full_name,repo.observed_head,path],
      {repository:repo.full_name,revision:repo.observed_head,path,blob:sha});
    const blob = addNode('blob',[sha],{sha});
    const check = addNode('check',[repo.full_name,repo.observed_head,path,sha],
      {check:'exact-tree-blob',repository:repo.full_name,revision:repo.observed_head,path,expected:sha});
    // Five independent typed relations per actual repository/path occurrence.
    link('SNAPSHOT_CONTAINS',snapshot,file);
    link('OCCURRENCE_HAS_PATH',file,pathId);
    link('OCCURRENCE_REFERENCES_BLOB',file,blob);
    link('SNAPSHOT_REQUIRES_CHECK',snapshot,check);
    link('CHECK_TARGETS_OCCURRENCE',check,file);
    counts.set(repo.id,counts.get(repo.id)+1);
  }
  let identical = 0, divergent = 0;
  for (const f of c.common_files) {
    const path = claimPath(f.path);
    const same = f.personal_blob_sha === f.organization_blob_sha;
    need(f.state === (same?'IDENTICAL_BLOB':'DIVERGED_BLOB'), 'GRAPH_CLASSIFICATION');
    if(same) identical++; else divergent++;
    occurrence(p,f.path,f.personal_blob_sha,path);
    occurrence(o,f.path,f.organization_blob_sha,path);
  }
  for(const [repo,entries] of [[p,c.personal_only_files],[o,c.organization_only_files]]) {
    for(const f of entries) occurrence(repo,f.path,f.blob_sha,claimPath(f.path));
  }
  const totals = {personal_files:counts.get(p.id),organization_files:counts.get(o.id),
    common_relative_paths:c.common_files.length,identical_blobs:identical,diverged_blobs:divergent,
    personal_only_paths:c.personal_only_files.length,organization_only_paths:c.organization_only_files.length};
  for(const [key,value] of Object.entries(totals)) need(c.totals[key]===value,'GRAPH_TOTAL_MISMATCH');
  for(const r of repos) need(r.file_count===counts.get(r.id),'GRAPH_FILE_COUNT');
  const body = {
    schema:GRAPH_SCHEMA, inventory_sha256:inventoryDigest(inventory),
    status:'DECLARED_SNAPSHOT_CLAIMS', nodes:[...nodes.values()].sort(byId),
    relations:[...relations.values()].sort(byId),
    counts:{nodes:nodes.size,relations:relations.size,occurrences:counts.get(p.id)+counts.get(o.id),unique_paths:paths.size},
  };
  return {...body,contentDigest:computeEvidenceCardDigest(body)};
}
