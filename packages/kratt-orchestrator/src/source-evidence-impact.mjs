import { buildSourceEvidenceGraph, sourceNodeId, GRAPH_SCHEMA } from './source-evidence-graph.mjs';
import { verifyEvidenceCardDigest } from '../../kratt-core/src/evidence-integrity.mjs';

const TYPES = Object.freeze({
  SNAPSHOT_CONTAINS:['snapshot','occurrence'],
  OCCURRENCE_HAS_PATH:['occurrence','path'],
  OCCURRENCE_REFERENCES_BLOB:['occurrence','blob'],
  SNAPSHOT_REQUIRES_CHECK:['snapshot','check'],
  CHECK_TARGETS_OCCURRENCE:['check','occurrence'],
});
const fail = code => { throw new Error(code); };
const ensure = (ok,code) => {if(!ok) fail(code);};

/** Structural check plus deterministic reconstruction from the independent inventory. */
export function validateSourceGraph(graph,inventory) {
  try {
    ensure(graph?.schema===GRAPH_SCHEMA && verifyEvidenceCardDigest(graph).ok,'GRAPH_DIGEST_INVALID');
    ensure(Array.isArray(graph.nodes)&&Array.isArray(graph.relations)&&graph.nodes.length<=50002&&graph.relations.length<=50000,'GRAPH_BOUNDS');
    const nodes=new Map();
    for(const n of graph.nodes) {
      ensure(typeof n.id==='string'&&!nodes.has(n.id),'GRAPH_DUPLICATE_NODE');
      nodes.set(n.id,n);
    }
    const ids=new Set();
    for(const e of graph.relations) {
      const pair=TYPES[e.kind];
      ensure(Object.hasOwn(TYPES,e.kind)&&pair[0]===nodes.get(e.from)?.kind&&pair[1]===nodes.get(e.to)?.kind,'GRAPH_EDGE_ENDPOINT');
      ensure(e.id===sourceNodeId('relation',e.kind,e.from,e.to)&&!ids.has(e.id),'GRAPH_EDGE_ID');
      ids.add(e.id);
    }
    ensure(graph.counts.nodes===nodes.size&&graph.counts.relations===ids.size,'GRAPH_COUNTS');
    const expected=buildSourceEvidenceGraph(inventory);
    ensure(graph.contentDigest===expected.contentDigest,'GRAPH_SOURCE_MISMATCH');
    return {ok:true,reason:null};
  } catch(error) {
    const code=error?.message;
    return {ok:false,reason:typeof code==='string'&&/^[A-Z_]{3,80}$/.test(code)?code:'GRAPH_VALIDATION_FAILED'};
  }
}

/** Reverse reachability across typed provenance edges; never claims code imports. */
export function sourceImpact(graph,inventory,{path,blob,maxVisited=50000}={}) {
  const verified=validateSourceGraph(graph,inventory);
  ensure(verified.ok,verified.reason);
  ensure((typeof path==='string')!==(typeof blob==='string'),'IMPACT_ONE_SELECTOR_REQUIRED');
  ensure(Number.isSafeInteger(maxVisited)&&maxVisited>0&&maxVisited<=50000,'IMPACT_BUDGET');
  const start=typeof path==='string'?sourceNodeId('path',path):sourceNodeId('blob',blob);
  const nodes=new Map(graph.nodes.map(n=>[n.id,n]));
  ensure(nodes.has(start),'IMPACT_TARGET_UNKNOWN');
  const reverse=new Map();
  for(const edge of graph.relations) {
    if(!reverse.has(edge.to)) reverse.set(edge.to,[]);
    reverse.get(edge.to).push(edge);
  }
  const seen=new Set([start]), queue=[start], links=new Set();
  for(let i=0;i<queue.length;i++) {
    for(const edge of reverse.get(queue[i])??[]) {
      links.add(edge.id);
      if(!seen.has(edge.from)) {
        ensure(seen.size<maxVisited,'IMPACT_BUDGET_EXCEEDED');
        seen.add(edge.from);queue.push(edge.from);
      }
    }
  }
  const affected=[...seen].map(id=>nodes.get(id));
  return {scope:'PROVENANCE_REACHABILITY_ONLY',target:start,
    occurrenceCount:affected.filter(n=>n.kind==='occurrence').length,
    repositories:[...new Set(affected.filter(n=>n.kind==='snapshot').map(n=>n.repository))].sort(),
    checkIds:affected.filter(n=>n.kind==='check').map(n=>n.id).sort(),
    nodeIds:[...seen].sort(),relationIds:[...links].sort()};
}
