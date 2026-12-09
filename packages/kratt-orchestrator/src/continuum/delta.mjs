import { buildSourceEvidenceGraph } from '../source-evidence-graph.mjs';
import { requireThat,seal } from './contracts.mjs';
function index(graph){
  return new Map(graph.nodes.filter(n=>n.kind==='occurrence').map(n=>[JSON.stringify([n.repository,n.path]),n]));
}
export function computeInventoryDelta(before,after){
  const left=buildSourceEvidenceGraph(before),right=buildSourceEvidenceGraph(after);
  const a=index(left),b=index(right),changes=[];
  let unchanged=0;
  for(const [key,x] of a){
    const y=b.get(key);
    if(y&&x.blob===y.blob){unchanged++;continue;}
    changes.push({repository:x.repository,path:x.path,kind:y?'MODIFIED':'REMOVED',
      before:x.blob,after:y?.blob??null});
  }
  for(const [key,y] of b)if(!a.has(key))changes.push({repository:y.repository,path:y.path,kind:'ADDED',before:null,after:y.blob});
  changes.sort((x,y)=>{const a=JSON.stringify([x.repository,x.path]),b=JSON.stringify([y.repository,y.path]);return a<b?-1:a>b?1:0;});
  const counts={added:0,removed:0,modified:0,unchanged};
  for(const change of changes)counts[change.kind.toLowerCase()]++;
  requireThat(unchanged+counts.removed+counts.modified===a.size&&
    unchanged+counts.added+counts.modified===b.size,'DELTA_PARTITION');
  return seal({schema:'3xt-inventory-delta/v1',before:left.inventory_sha256,after:right.inventory_sha256,
    changes,counts,scope:'REPOSITORY_PATH_BLOB_ONLY'});
}
