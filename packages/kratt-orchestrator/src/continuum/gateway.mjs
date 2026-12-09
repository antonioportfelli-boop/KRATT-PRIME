import { createGitHubEvidenceReader } from '../source-inventory-verifier.mjs';
import { requireThat,safeCopy } from './contracts.mjs';

/** Wrap the existing restricted GET adapter. The injected reader is trusted host code. */
export function createBudgetedGateway({get,maxCalls=128,maxParallel=4}={}){
  requireThat(typeof get==='function'&&Number.isSafeInteger(maxCalls)&&maxCalls>=1&&maxCalls<=512&&
    Number.isSafeInteger(maxParallel)&&maxParallel>=1&&maxParallel<=8,'GATEWAY_CONFIGURATION');
  let calls=0,active=0,failures=0;
  const read=async path=>{
    requireThat(calls<maxCalls,'GATEWAY_BUDGET');
    requireThat(active<maxParallel,'GATEWAY_CONCURRENCY');
    calls++;active++;
    try{return safeCopy(await get(path));}
    catch(error){failures++;throw error;}
    finally{active--;}
  };
  return Object.freeze({read,stats:()=>({calls,active,failures,maxCalls,maxParallel})});
}
export function createLiveGateway({token,maxCalls,maxParallel}={}){
  return createBudgetedGateway({get:createGitHubEvidenceReader({token}),maxCalls,maxParallel});
}
