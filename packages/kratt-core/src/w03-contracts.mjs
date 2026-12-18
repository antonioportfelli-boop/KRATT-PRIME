import { digest,exact,isId,isSha,validWindow,CIA_VERSION } from './sovereign-cia-trust.mjs';
import { SOURCE_SCOPE,SOURCE_VERSION } from './w03-source-authority.mjs';
import { FABRIC_EVENT_SCHEMA } from './fabric-event.mjs';
import { KRATT_SCHEMA_VERSION } from './contracts.mjs';

// Versioned binding index. Each payload retains its established validator and
// wire representation. A valid binding alone is never permission to act.
export const CONTRACT_INDEX_VERSION='w03-contract-index/v1';
export const contracts=Object.freeze({
 RepositoryAuthorityRecord:SOURCE_VERSION,WorkloadIdentity:'sovereign-uip/v1',
 RuntimeDescriptor:'w03-runtime/v1',HostObservation:'w03-host/v1',FabricEvent:FABRIC_EVENT_SCHEMA,
 TaskEnvelope:KRATT_SCHEMA_VERSION,EvidenceEnvelope:KRATT_SCHEMA_VERSION,PolicyDecision:KRATT_SCHEMA_VERSION,
 ExecutionLease:'omega-lease/v1',ResourceReservation:'omega2-reserved-v1',
 ExecutionReceipt:'3xt-omega-phase2-receipt/v1',DeliveryReceipt:'drc-jackbot-readback-v1',
 RevocationRecord:'drc-grant-revocation-v1',RecoveryRecord:'drc-inbox/v1',
 ObservationSnapshot:'0.2.0',DecisionProvenance:'relativity/v1'
});
const metadata=['tenantId','sourceIdentity','sourceCommit','correlationId','causationId',
 'authorityScope','issuedAt','expiresAt'];
export function verifyBinding(kind,b,payload,expected,now){
 try{
  return Object.hasOwn(contracts,kind)&&exact(b,[...metadata,'schemaVersion','payloadDigest'])&&
   b.schemaVersion===contracts[kind]&&b.authorityScope===SOURCE_SCOPE&&validWindow(b,now)&&
   [b.tenantId,b.correlationId,b.causationId].every(isId)&&isSha(b.sourceCommit)&&
   /^(github|gitlab)\.com:[1-9][0-9]{0,19}$/.test(b.sourceIdentity)&&
   metadata.slice(0,6).every(k=>b[k]===expected[k])&&
   b.payloadDigest===digest(kind==='HostObservation'?'w03-host-payload':'w03-'+kind,payload);
 }catch{return false;}
}
export const canonicalProfile=Object.freeze({domain:CIA_VERSION,limitBytes:65536,unicode:'NFC',integers:'safe'});
