import { buildRegistry } from './nexus-registry.mjs';
import { VERSION } from './nexus-contracts.mjs';

// A host-scoped registry for source checkout. Every global ownership decision
// stays unresolved. No live SCM adapter is activated from the sandbox.
export function sandboxRegistry(pins){
 const components=Object.keys(pins).map(id=>({id}));
 const repositories=Object.values(pins).map(p=>({provider:p.provider,repositoryId:p.immutableRepositoryId,
  key:p.provider+':'+p.immutableRepositoryId,head:p.commitSha,observed:'UNVERIFIED',
  url:'https://'+p.providerInstance+'/'+p.repositoryPath}));
 const providers=[...new Set(repositories.map(p=>p.provider))].map(id=>({id,observed:'UNVERIFIED',runtime:'NOT_CONNECTED'}));
 return buildRegistry({providers,components,repositories,
  dependencies:[{component:'kratt-prime',requires:'frame-9',kind:'REQUIRED'},
    {component:'goliath-os',requires:'kratt-prime',kind:'REQUIRED'}],
  ownership:components.map(({id},i)=>({componentId:id,canonical:null,candidates:[repositories[i].key],status:'BLOCKED'})),
  compatibility:providers.map(({id})=>({provider:id,mode:'NOT_CONNECTED',contract:VERSION}))});
}
