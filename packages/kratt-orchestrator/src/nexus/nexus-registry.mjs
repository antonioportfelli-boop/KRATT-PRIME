import {REVISION} from "./nexus-contracts.mjs";
const ID=/^[a-z][a-z0-9._-]{0,63}$/;
const SOURCE=/^[A-Za-z0-9][A-Za-z0-9:_./-]{0,191}$/;
const OBSERVATION=new Set(["READ_VERIFIED","DOCUMENTED_ONLY","UNVERIFIED","BLOCKED"]);
const checkId = (id,code)=>{if(typeof id!=="string" || !ID.test(id)) throw new TypeError(code);};

export function buildRegistry({providers,components,repositories,dependencies,ownership,compatibility}={}) {
  for (const list of [providers,components,repositories,dependencies,ownership,compatibility]) {
    if (!Array.isArray(list) || list.length>512) throw new TypeError("NEXUS_REGISTRY_INVALID");
  }
  function indexed(list,idField,validate) {
    const index=new Map();
    for(const entry of list) {
      validate(entry);
      const key=entry[idField];
      if(index.has(key)) throw new TypeError("NEXUS_REGISTRY_DUPLICATE:"+key);
      index.set(key,Object.freeze({...entry}));
    }
    return index;
  }
  const providerIndex=indexed(providers,"id",p=>{
    checkId(p.id,"NEXUS_PROVIDER_ID_INVALID");
    if(!OBSERVATION.has(p.observed) || p.runtime!=="NOT_CONNECTED") throw new TypeError("NEXUS_PROVIDER_EVIDENCE_INVALID");
  });
  const componentIndex=indexed(components,"id",c=>checkId(c.id,"NEXUS_COMPONENT_ID_INVALID"));
  const repositoryIndex=indexed(repositories,"key",r=>{
    if(!providerIndex.has(r.provider) || typeof r.repositoryId!=="string" || !SOURCE.test(r.repositoryId) ||
       r.key!==r.provider+":"+r.repositoryId || typeof r.head!=="string" || !REVISION.test(r.head) ||
       !OBSERVATION.has(r.observed) || typeof r.url!=="string" || new URL(r.url).protocol!=="https:") {
      throw new TypeError("NEXUS_SOURCE_PIN_INVALID");
    }
  });
  const ownershipIndex=indexed(ownership,"componentId",row=>{
    if(!componentIndex.has(row.componentId) || !Array.isArray(row.candidates) || row.candidates.length>32 ||
       row.candidates.some(pin=>!repositoryIndex.has(pin)) || new Set(row.candidates).size!==row.candidates.length) {
      throw new TypeError("NEXUS_OWNERSHIP_INVALID");
    }
    if (row.canonical!==null && (row.status!=="VERIFIED" || !row.candidates.includes(row.canonical) ||
        typeof row.decision!=="string" || !row.decision.trim())) throw new TypeError("NEXUS_CANONICAL_UNVERIFIED");
    if (row.canonical===null && row.status!=="BLOCKED") throw new TypeError("NEXUS_OWNERSHIP_UNRESOLVED");
  });
  const graph=new Map(components.map(c=>[c.id,new Set()]));
  for (const {component,requires,kind} of dependencies) {
    if(!graph.has(component) || !graph.has(requires) || kind!=="REQUIRED" ||
       graph.get(component).has(requires)) throw new TypeError("NEXUS_DEPENDENCY_INVALID");
    graph.get(component).add(requires);
  }
  const order=[], active=new Set(), done=new Set();
  function visit(key) {
    if(active.has(key)) throw new TypeError("NEXUS_DEPENDENCY_CYCLE");
    if(done.has(key)) return;
    active.add(key);
    for(const dep of [...graph.get(key)].sort()) visit(dep);
    active.delete(key); done.add(key); order.push(key);
  }
  for(const name of [...graph.keys()].sort()) visit(name);
  const compatibilityIndex=indexed(compatibility,"provider",x=>{
    if(!providerIndex.has(x.provider) || x.contract!=="nexus.operation/v1" ||
       !["FIXTURE","MANUAL_PENDING","NOT_CONNECTED"].includes(x.mode)) throw new TypeError("NEXUS_COMPATIBILITY_INVALID");
  });
  if (compatibilityIndex.size!==providerIndex.size) throw new TypeError("NEXUS_COMPATIBILITY_INCOMPLETE");
  return Object.freeze({
    resolve(component) {
      const row=ownershipIndex.get(component);
      if(!row?.canonical) return Object.freeze({status:"BLOCKED",reason:"CANONICAL_SOURCE_UNRESOLVED"});
      return Object.freeze({status:"SOURCE_PINNED",source:repositoryIndex.get(row.canonical)});
    },
    order:Object.freeze(order),
    providers:Object.freeze([...providerIndex.values()]),
    sourceCount:repositoryIndex.size,
  });
}
