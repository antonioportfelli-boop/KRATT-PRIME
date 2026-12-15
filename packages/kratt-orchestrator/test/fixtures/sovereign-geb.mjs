import { generateKeyPairSync, sign } from 'node:crypto';
import { CIA_VERSION, canonical, digest, signStatement, createTrustStore } from '../../../kratt-core/src/sovereign-cia-trust.mjs';
import { UIP_VERSION, encodeHello, issueChallenge } from '../../../kratt-core/src/sovereign-uip.mjs';
import { canonicalTaskDigest } from '../../../kratt-core/src/policy.mjs';
import { GEB_ACTION, prepareGebTask, reservationId } from '../../src/omega/sovereign-geb.mjs';
import { RATE_CAPABILITY } from '../../src/omega/contract-rate.mjs';
import { prepareOmegaPhase2Task } from '../../src/omega/phase2-runtime.mjs';
import { createOmegaAuthority, canonicalOmegaAuthorityPayload } from '../../src/omega/phase2-authority.mjs';
const now=Date.parse('2026-12-15T12:00:00Z');
const roles=['ARHIDEKT','goliath-os','kratt-prime','omega','cerberus','toepaera','pandora'];
const sourceCommit='df347071c479245590ad1d2ae5b126f38ad56cf4';
export function gebFixture(){
 const keys=Object.fromEntries(roles.map(r=>[r,generateKeyPairSync('ed25519')]));
 const grantKey=generateKeyPairSync('ed25519'), evidenceKey=generateKeyPairSync('ed25519');
 const pins=Object.fromEntries(roles.map((r,i)=>[r,(i+1).toString(16).repeat(40)]));
 pins.omega=sourceCommit;
 const tenant='ci-geb',accountId='sandbox-'+tenant,policyVersion='geb-policy-1';
 const window={issuedAt:now-1000,expiresAt:now+60000};
 const trust=createTrustStore({revision:1,keys:roles.map(component=>({keyId:'key:'+component,component,tenant,sourceSha:pins[component],
 publicKeyPem:keys[component].publicKey.export({type:'spki',format:'pem'}),notBefore:now-10000,notAfter:now+100000,revoked:false}))},{minimumRevision:1});
 const target={resource_type:'omega-sandbox-account',resource_id:accountId};
 const context={schema_version:'kratt-prime/v0.1',authorities:['sandbox-compute'],allowed_targets:[target],
 policies:[{action:GEB_ACTION,required_authority:'sandbox-compute',target_types:[target.resource_type],side_effect_class:'READ_ONLY'}],
 evaluated_at:new Date(now-1000).toISOString(),expires_at:new Date(now+60000).toISOString(),kill_switch:false};
 const authority=createOmegaAuthority({audience:'omega-local:'+accountId,policyVersion,now:()=>now,
 trustedKeys:[{issuer:'sandbox-issuer',keyId:'omega-grant',publicKey:grantKey.publicKey,principals:['goliath-os'],capabilities:[RATE_CAPABILITY]}]});
 const signerIdentity={issuer:'sandbox-evidence',keyId:'evidence-1',audience:'sandbox-review'};
 const attestation={...signerIdentity,privateKey:evidenceKey.privateKey};
 const verifierIdentity={...signerIdentity,publicKey:evidenceKey.publicKey};
 const body=(role,fields)=>({version:CIA_VERSION,keyId:'key:'+role,...window,...fields});
 const signed=(kind,role,fields)=>signStatement(kind,body(role,fields),keys[role].privateKey);
 function request(taskId='rate-1',{quantity=84,duration=2,challenge=issueChallenge(),units=1,action=GEB_ACTION,expiry=window.expiresAt,attestExpiry=window.expiresAt}={}){
  const scope={tenant,source:'goliath-os',destination:'kratt-prime',sourceSha:pins['goliath-os'],destinationSha:pins['kratt-prime']};
  const h={version:UIP_VERSION,keyId:'key:goliath-os',...window,...scope,challenge,capabilities:GEB_ACTION,versions:'1'};
  const hello=encodeHello(h,keys['goliath-os'].privateKey);
  const host={enabled:true,tenant,accountId,policyVersion,sourceCommit,pins,trust,now:()=>now,context:structuredClone(context),
   uip:{expected:{...scope,challenge},minimumVersion:1,allowedCapabilities:[GEB_ACTION]}};
  const task={schema_version:'kratt-prime/v0.1',task_id:taskId,actor:scope.source,action,target,
   constraints:{quantity,duration,challenge,omegaSourceSha:sourceCommit,policyVersion},required_evidence:[{claim_type:'INTEGRATION_VERIFIED',subject:accountId,required:true,revision:sourceCommit}],
   created_at:new Date(now-1000).toISOString(),requested_authority:[],status:'PENDING'};
  const evidence=[{schema_version:'kratt-prime/v0.1',evidence_id:'evidence-'+taskId,subject:accountId,claim_type:'INTEGRATION_VERIFIED',
   source:{source_type:'test',source_id:'fixture',revision:sourceCommit},observed_at:new Date(now-1000).toISOString(),
   verification_method:'fixture',result:'VERIFIED',artifact_digest:null,metadata:{}}];
  const budget={units,currency:'compute-unit',reservationId:reservationId(tenant,taskId)};
  const binding={...scope,taskId,taskDigest:canonicalTaskDigest(task),capability:action,nonce:challenge};
  const root=signed('grant','ARHIDEKT',{...binding,issuer:'ARHIDEKT',subject:'goliath-os',parentDigest:null});
  const envelope=signed('task','goliath-os',{...binding,grantDigest:digest('grant-record',root)});
  const envelopeDigest=digest('task-record',envelope);
  const details={cerberus:digest('policy-context',host.context),toepaera:digest('evidence-set',evidence),pandora:digest('budget',budget)};
  const attestations=Object.fromEntries(Object.entries(details).map(([role,detailDigest])=>[role,signed('attestation:'+role,role,{tenant,envelopeDigest,decision:'APPROVE',detailDigest,expiresAt:attestExpiry})]));
  const packet={task,envelope,grants:[root],attestations,evidence,budget};
  const candidate=canonical('geb-candidate',packet).toString();
  const prepared=prepareGebTask(hello,candidate,host);
  let credential=null;
  if(prepared.status==='PREPARED_ONLY'){
   const p=prepareOmegaPhase2Task(prepared.task);
   const unsigned={schema:'3xt-omega-authority/v1',issuer:'sandbox-issuer',keyId:'omega-grant',audience:'omega-local:'+accountId,
    ...Object.fromEntries(['taskId','requestDigest','inputDigest','principalId','capabilityId','policyVersion'].map(k=>[k,p[k]])),
    nonce:challenge,issuedAt:new Date(now-1000).toISOString(),expiresAt:new Date(expiry).toISOString()};
   credential={...unsigned,signature:sign(null,canonicalOmegaAuthorityPayload(unsigned),grantKey.privateKey).toString('base64url')};
  }
  const wire=(changes={})=>canonical('geb-wire',{hello,candidate,credential,...changes}).toString();
  return {host,hello,candidate,packet,prepared,credential,wire};
 }
 return {request,authority,attestation,verifierIdentity,accountId,sourceCommit,now,tenant,pins,trust,signed};
}
