import { claims, hash, requireThat, unique } from './contracts.mjs';

export const assertionDigest=({subject,predicate,value,kind,dependencies})=>hash({subject,predicate,value,kind,dependencies});
export const recordDigest=(tenant,record)=>hash({tenant,record});
export function dependencyGraph(nodes){
  requireThat(nodes.length<=96&&unique(nodes.map(n=>n.id)),'GRAPH_SIZE');
  const map=new Map(nodes.map(n=>[n.id,n])), active=new Set(), done=new Set(), order=[],reverse=new Map();
  function visit(id){
    requireThat(map.has(id)&&!active.has(id),'CYCLE_OR_MISSING');
    if(done.has(id)) return;
    active.add(id);
    const n=map.get(id);
    requireThat(n.dependencies.length<=24,'FANOUT');
    for(const k of n.dependencies){
      visit(k);
      if(!reverse.has(k)) reverse.set(k,new Set());
      reverse.get(k).add(id);
    }
    active.delete(id);done.add(id);order.push(n);
  }
  for(const n of nodes) visit(n.id);
  function impact(changed){
    const affected=new Set(changed);
    for(const k of affected) for(const child of reverse.get(k)??[]) affected.add(child);
    return [...affected].sort();
  }
  // Minimal generators for the transitive closure of conjunctive prerequisites.
  const minimal=ids=>[...new Set(ids)].filter(i=>!ids.some(j=>j!==i&&impact([j]).includes(i)));
  return {order,impact,minimal,reverse};
}
export function contradictionGraph(nodes){
  const conflicts=[];
  for(const [i,a] of nodes.entries()) for(const b of nodes.slice(i+1)){
    if(a.subject===b.subject&&a.predicate===b.predicate&&a.value!==b.value)
      conflicts.push({claims:[a.id,b.id],reason:'EXCLUSIVE_VALUES',proposal:'PRESERVE_DISAGREEMENT'});
  }
  return conflicts;
}
export function evaluateDependencies(d,pinned,now,changes={}){
  const cs=claims(d), graph=dependencyGraph(cs);
  const conflicts=contradictionGraph(cs), disputed=new Set(conflicts.flatMap(x=>x.claims));
  const records=new Map(d.evidenceReferences.map(e=>[e.id,e]));
  const states=new Map(),gaps=[];
  const trusted=new Set(pinned);
  for(const c of graph.order){
    const used=c.references.map(k=>records.get(k)).filter(e=>e.id!==changes.omit);
    const aligned=used.filter(e=>trusted.has(recordDigest(d.tenantId,e))&&e.assertionDigest===assertionDigest(c));
    const current=aligned.filter(e=>e.validFrom<=now&&now<e.validUntil);
    const origins=new Set(current.filter(e=>e.stance==='SUPPORTS').map(e=>e.origin));
    const contradicts=current.some(e=>e.stance==='CONTRADICTS');
    const depends=c.dependencies.every(id=>states.get(id).state==='SUPPORTED');
    let state;
    if(disputed.has(c.id)||contradicts||c.kind==='DISPUTED'){
      state='CONTRADICTED';
      if(contradicts) conflicts.push({claims:[c.id],reason:'COUNTEREVIDENCE',proposal:'REQUEST_MORE_EVIDENCE'});
    }else if(c.kind==='UNKNOWN'||c.id===changes.invalidate||!depends) state='INSUFFICIENT';
    else if(aligned.length!==used.length||aligned.some(e=>now<e.validFrom)) state='UNVERIFIED';
    else if(aligned.some(e=>now>=e.validUntil)) state='EXPIRED';
    else if(c.kind==='DERIVED_FACT'&&(!c.dependencies.length||
        c.dependencies.some(k=>!['OBSERVED_FACT','DERIVED_FACT'].includes(states.get(k).kind)))) state='INSUFFICIENT';
    else if(!['OBSERVED_FACT','DERIVED_FACT','ASSUMPTION'].includes(c.kind)) state='UNVERIFIED';
    else state=origins.size>=d.policySnapshot.minOrigins?'SUPPORTED':origins.size?'PARTIALLY_SUPPORTED':'INSUFFICIENT';
    const row={id:c.id,kind:c.kind,critical:c.critical,state,origins:[...origins].sort(),dependencies:c.dependencies,
      references:used.map(e=>e.id),fresh:current.length,pinned:aligned.length};
    states.set(c.id,row);
    if(state!=='SUPPORTED') gaps.push(row);
  }
  const affected=graph.impact(gaps.map(x=>x.id));
  const verified=!cs.some(c=>c.critical&&affected.includes(c.id));
  const count=d.evidenceReferences.length;
  const rows=[...states.values()];
  return {verified,rows,conflicts,gaps,affected,minimalInvalidation:graph.minimal(gaps.map(g=>g.id)),
    coverage:1-gaps.length/cs.length,freshness:count?rows.reduce((s,x)=>s+x.fresh,0)/count:null,
    provenance:count?rows.reduce((s,x)=>s+x.pinned,0)/count:null};
}
export const detectInvalidatedAssumptions=result=>result.gaps.filter(c=>c.kind==='ASSUMPTION');
export function temporalIndex(d){
  const end=Math.min(d.validUntil,d.policySnapshot.validUntil,...d.evidenceReferences.map(e=>e.validUntil));
  return {validFrom:d.createdAt,validUntil:end,reviewAfter:Math.min(end,...d.evidenceReferences.map(e=>e.reviewAfter)),
    policyVersion:d.policySnapshot.version,contextVersion:d.context.version};
}
export function contextTransition(a,b){
  const changed=Object.keys(a).filter(k=>hash(a[k])!==hash(b[k]));
  return {changed,distance:changed.length/Object.keys(a).length,compatible:changed.length===0,
    invalidated:changed.length?['decision','admission']:[]};
}

// A hypothesis may be registered only against separately pinned support.
// Registration does not turn a sensitivity scenario into a causal estimate.
export function impactAnalysis(d,verification,edges,changed){
  hash(edges);
  requireThat(Array.isArray(edges)&&edges.length<=128&&Array.isArray(changed)&&changed.length<=48,'GRAPH_SIZE');
  const nodes=claims(d).map(c=>({id:c.id,dependencies:[...c.dependencies]}));
  const exists=id=>nodes.some(n=>n.id===id);
  const supported=id=>verification.rows.some(x=>x.id===id&&x.state==='SUPPORTED');
  const conflicts=[];
  requireThat(changed.every(exists),'UNKNOWN_NODE');
  for(const edge of edges){
    const {from,to,type}=edge;
    requireThat(exists(from)&&exists(to)&&['REQUIRES','SUPPORTS','CONTRADICTS','DERIVES_FROM','ASSUMES',
      'CONSTRAINS','POTENTIALLY_INFLUENCES','CAUSALLY_INFLUENCES'].includes(type),'EDGE');
    if(type==='CAUSALLY_INFLUENCES'){
      requireThat(typeof edge.model==='string'&&edge.model.length>0&&
        Array.isArray(edge.assumptions)&&edge.assumptions.length>0&&
        edge.assumptions.every(id=>d.assumptions.some(a=>a.id===id)&&supported(id))&&
        Array.isArray(edge.support)&&edge.support.length>0&&
        edge.support.every(id=>d.factualClaims.some(c=>c.id===id)&&supported(id)),'CAUSAL_SUPPORT');
    }
    if(type==='CONTRADICTS'){conflicts.push({from,to,proposal:'ESCALATE'});continue;}
    const forward=['REQUIRES','ASSUMES','DERIVES_FROM'].includes(type);
    const dependent=nodes.find(n=>n.id===(forward?from:to));
    const parent=forward?to:from;
    if(!dependent.dependencies.includes(parent))dependent.dependencies.push(parent);
  }
  const graph=dependencyGraph(nodes);
  return {conflicts,affected:graph.impact(changed),minimalRoots:graph.minimal(changed),authority:'NONE'};
}
