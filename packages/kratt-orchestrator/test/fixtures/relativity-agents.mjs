import {generateKeyPairSync} from 'node:crypto';
import {signStatement} from '../../../kratt-core/src/sovereign-cia-trust.mjs';
import {claims} from '../../src/omega/relativity/contracts.mjs';
import {rank} from '../../src/omega/relativity/core.mjs';
export function reviewers({d,host,now}){
  const enrollment=[],submissions=[];
  for(const [id,index] of [['001',2],['051',4],['101',1]]){
    const {publicKey,privateKey}=generateKeyPairSync('ed25519');
    const lens=d.perspectives[index],scope=d.policySnapshot.scope,identity='sandbox-'+id;
    enrollment.push({id,key:publicKey,identity,tenant:d.tenantId,model:'local-v1',scopes:['decide',scope],status:'active'});
    submissions.push(signStatement('agent-decision',{agent_id:id,authenticated_identity:identity,model_identity:'local-v1',
      capability_scope:scope,decision:rank(d,host,now,{lens}).choice,claim_references:claims(d).map(x=>x.id),
      evidence_references:d.evidenceReferences.map(x=>x.id),assumptions:d.assumptions.map(x=>x.id),
      perspective:lens.id,uncertainty:d.uncertainty,execution_request:false,created_at:now,
      decisionDigest:d.inputDigest,tenant:d.tenantId},privateKey));
  }
  return {enrollment,submissions};
}
