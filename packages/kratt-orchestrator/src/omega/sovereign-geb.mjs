import { reviewPacket } from './relativity/boundary.mjs';
import { canonical, digest, exact, isId, isSha } from '../../../kratt-core/src/sovereign-cia-trust.mjs';
import { verifyCandidate } from '../../../kratt-core/src/sovereign-cia-proof.mjs';
import { verifyHello } from '../../../kratt-core/src/sovereign-uip.mjs';
import { RATE_CAPABILITY } from './contract-rate.mjs';
import { prepareOmegaPhase2Task } from './phase2-runtime.mjs';
import { createOmegaPhase3PostgresRuntime, createOmegaComputationVerifier } from './phase3-attestation.mjs';
import { isOmegaAuthorityFor } from './phase2-authority.mjs';
import { pinOmegaLease } from '../../../kratt-core/src/postgres-omega-lease.mjs';

export const GEB_ACTION='omega.sandbox.rate';
const denied=reason=>Object.freeze({status:'DENIED',reason,remoteDispatchAllowed:false,financialOperationsAllowed:false});
const blocked=reason=>Object.freeze({status:'BLOCKED',reason,remoteDispatchAllowed:false,financialOperationsAllowed:false});
const prefix='geb:';
const stableId=(tenant,taskId)=>prefix+digest('geb-task-id',{tenant,taskId}).slice(7);
export const reservationId=stableId;

/** Pure mapping of a signed discovery + CIA request to the existing OMEGA task.
 * Only one deterministic, local rate capability. No keys, URLs, pool options
 * or arbitrary execution instructions are accepted from wire data.
 */
export function prepareGebTask(hello,candidate,host){
 try{
  const now=host.now();
  const {tenant,accountId,sourceCommit,policyVersion}=host;
  if(host.enabled!==true||!isId(tenant)||accountId!=='sandbox-'+tenant||!isSha(sourceCommit)||
   sourceCommit!==host.pins?.omega||!isId(policyVersion)||!Number.isSafeInteger(now)||
   typeof hello!=='string'||typeof candidate!=='string'||Buffer.byteLength(candidate)>65536)return denied('GEB_HOST_OR_WIRE');
  const p=JSON.parse(candidate);
  if(!exact(p,['body','domain','kind'])||p.domain!=='sovereign-cia/v1'||p.kind!=='geb-candidate'||canonical('geb-candidate',p.body).toString()!==candidate)return denied('GEB_CANDIDATE_FRAME');
  const packet=p.body;
  if(host.revokedGrantDigests!==undefined&&(!Array.isArray(host.revokedGrantDigests)||
   !Array.isArray(packet.grants)||packet.grants.some(g=>host.revokedGrantDigests.includes(digest('grant-record',g)))))return denied('GEB_GRANT_REVOKED');
  const u=verifyHello(hello,{...host.uip,trust:host.trust,now});
  if(!u.verified||u.source!=='goliath-os'||u.destination!=='kratt-prime'||u.tenant!==tenant||
   u.sourceSha!==host.pins['goliath-os']||u.destinationSha!==host.pins['kratt-prime']||
   !u.capabilities.includes(GEB_ACTION))return denied('GEB_DISCOVERY');
  const proof=verifyCandidate(JSON.stringify(packet),{trust:host.trust,pins:host.pins,tenant,now,
   context:host.context,readOnlyActions:[GEB_ACTION],resourceLimit:1,
   delegationPolicy:host.delegationPolicy,minimumDelegationRevision:host.minimumDelegationRevision});
  if(!proof.verified||proof.source!==u.source||proof.destination!==u.destination||
   proof.nonce!==u.challenge)return denied('GEB_CIA');
  const t=packet.task, c=t.constraints, b=packet.budget;
  if(t.action!==GEB_ACTION||t.target.resource_type!=='omega-sandbox-account'||t.target.resource_id!==accountId||
   !exact(c,['quantity','duration','challenge','omegaSourceSha','policyVersion'])||
   c.challenge!==u.challenge||c.omegaSourceSha!==sourceCommit||c.policyVersion!==policyVersion||
   b.units!==1||b.reservationId!==stableId(tenant,t.task_id))return denied('GEB_SCOPE');
  reviewPacket(packet,host,now);
  // Every signed artifact's validity is an upper bound for the OMEGA grant.
  const deadline=Math.min(u.expiresAt,proof.expiresAt,Date.parse(host.context.expires_at),
    ...packet.grants.map(g=>g.body.expiresAt),...Object.values(packet.attestations).map(a=>a.body.expiresAt));
  if(!Number.isSafeInteger(deadline)||deadline<=now)return denied('GEB_DEADLINE');
  const taskId=stableId(tenant,t.task_id);
  if(host.nativeCorrelation!==undefined&&host.nativeCorrelation!==taskId)return denied('GEB_NATIVE_CORRELATION');
  const bindingDigest=digest('geb-binding',{hello,candidate});
  const task={schemaVersion:2,taskId,correlationId:host.nativeCorrelation??(prefix+bindingDigest.slice(7)),causationId:null,
    capabilityId:RATE_CAPABILITY,input:{quantity:c.quantity,duration:c.duration},principalId:u.source,
    policyVersion,resourceLimits:{computeUnits:1},deadline,idempotencyKey:taskId};
  const prepared=prepareOmegaPhase2Task(task);
  return Object.freeze({status:'PREPARED_ONLY',task:Object.freeze({...task,input:Object.freeze(task.input),resourceLimits:Object.freeze(task.resourceLimits)}),
    requestDigest:prepared.requestDigest,bindingDigest,nonce:u.challenge,deadline});
 }catch{return denied('GEB_INVALID_OR_UNAVAILABLE');}
}

/** Composes the actual existing OMEGA PostgreSQL leased runtime and phase III
 * verifier. Independent OMEGA grant required; this bridge never mints one.
 * Host config is trusted, process-local and separate from all request data.
 */
export function createGebSandbox({host,pool,lease,authority,capacityUnits,attestation,verifierIdentity,beforeAppendCommit=null}={}){
 if(host?.enabled!==true||!isId(host.tenant)||host.accountId!=='sandbox-'+host.tenant||
  !Number.isSafeInteger(capacityUnits)||capacityUnits<1||capacityUnits>16||
  !isOmegaAuthorityFor(authority,'omega-local:'+host.accountId))throw new TypeError('GEB_SANDBOX_CONFIG');
 const pinned=pinOmegaLease(lease,host.accountId);
 const runtime=createOmegaPhase3PostgresRuntime({pool,lease:pinned,authority,beforeAppendCommit,accountId:host.accountId,
  capacityUnits,sourceCommit:host.sourceCommit,now:host.now,enabled:true,attestation});
 const verifier=createOmegaComputationVerifier({...verifierIdentity,accountId:host.accountId,sourceCommit:host.sourceCommit});
 return Object.freeze({
  async submit(wire){
   try{
    if(typeof wire!=='string'||Buffer.byteLength(wire)>65536)return denied('GEB_WIRE');
    const w=JSON.parse(wire);
    if(!exact(w,['body','domain','kind'])||w.domain!=='sovereign-cia/v1'||w.kind!=='geb-wire'||
     !exact(w.body,['hello','candidate','credential'])||canonical('geb-wire',w.body).toString()!==wire)return denied('GEB_WIRE');
    const {hello,candidate,credential}=w.body;
    const p=prepareGebTask(hello,candidate,host);
    if(p.status!=='PREPARED_ONLY')return p;
    if(!credential||credential.nonce!==p.nonce||Date.parse(credential.expiresAt)>p.deadline||
     credential.requestDigest!==p.requestDigest)return denied('GEB_OMEGA_GRANT_BINDING');
    // Dedicated disposable database only. The host still owns credentials,
    // schema privileges and the isolation boundary; a database name is not authentication.
    const db=await pool.query('SELECT current_database() AS name');
    if(db.rows?.length!==1||db.rows[0].name!=='kratt_inference_test')return denied('GEB_DISPOSABLE_DB_REQUIRED');
    const refreshed=prepareGebTask(hello,candidate,host);
    if(refreshed.status!=='PREPARED_ONLY'||refreshed.requestDigest!==p.requestDigest)return denied('GEB_RECHECK');
    const result=await runtime.process(p.task,credential);
    if(!['COMPLETED','REPLAYED'].includes(result.status))return Object.freeze({...result,remoteDispatchAllowed:false,financialOperationsAllowed:false});
    const signed=await runtime.attest(p.task,credential);
    if(signed.status!=='SIGNED_LOCAL_ATTESTATION')return blocked('GEB_SETTLED_ATTESTATION_UNAVAILABLE');
    const verified=verifier.verify(signed.bundle,p.task);
    if(verified.status!=='VERIFIED_LOCAL_RECOMPUTATION'||
     verified.receiptDigest!==result.receipt.receiptDigest)return blocked('GEB_SETTLED_EVIDENCE_UNVERIFIED');
    return Object.freeze({status:result.status,mode:'GOVERNED_LOCAL_PURE_COMPUTE',bindingDigest:p.bindingDigest,
      bundle:signed.bundle,journal:result.journal,verification:verified,remoteDispatchAllowed:false,financialOperationsAllowed:false});
   }catch{return blocked('GEB_DEPENDENCY_OR_WRITE_UNCERTAIN');}
  },
  status:()=>runtime.status()
 });
}
