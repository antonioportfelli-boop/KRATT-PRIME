import { isDigest } from '../../../kratt-core/src/sovereign-cia-trust.mjs';
import { prepareGebTask } from './sovereign-geb.mjs';
import { createOmegaComputationVerifier } from './phase3-attestation.mjs';
const denied=()=>Object.freeze({status:'BLOCKED',receiptVerified:false,runtimeVerified:false,admission:'DENY'});
/** Host owns GEB context, expected challenge and verifier identity. The wire
 * cannot supply trust config. Reuse real GEB task binding and OMEGA verifier.
 * This verifies receipt content only, not CRF source approval, dual signatures,
 * journal inclusion or durable challenge consumption.
 */
export function verifyCrfGebReceipt({hello,candidate,bundle,observation}, {gebHost,verifierIdentity}={}){
 try{
  if(!observation||observation.source!=='goliath-os'||observation.destination!=='kratt-prime'||
   !isDigest(observation.receiptDigest)||typeof observation.challenge!=='string')return denied();
  const p=prepareGebTask(hello,candidate,gebHost);
  if(p.status!=='PREPARED_ONLY'||p.nonce!==observation.challenge)return denied();
  // Revocation must be explicitly supplied by trusted host; no implicit default.
  if(typeof verifierIdentity?.isRevoked!=='function')return denied();
  const verifier=createOmegaComputationVerifier({...verifierIdentity,accountId:gebHost.accountId,sourceCommit:gebHost.sourceCommit});
  const proof=verifier.verify(bundle,p.task);
  if(proof.status!=='VERIFIED_LOCAL_RECOMPUTATION'||proof.receiptDigest!==observation.receiptDigest)return denied();
  return Object.freeze({status:'CRF_GEB_RECEIPT_VERIFIED_ONLY',receiptVerified:true,receiptDigest:proof.receiptDigest,
   requestDigest:proof.requestDigest,evidenceDigest:proof.evidenceDigest,bindingDigest:p.bindingDigest,
   challenge:p.nonce,journalInclusionVerified:false,runtimeVerified:false,admission:'DENY'});
 }catch{return denied();}
}
