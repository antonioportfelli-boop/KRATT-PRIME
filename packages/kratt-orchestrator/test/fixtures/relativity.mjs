import { hash,seal,lenses,version } from '../../src/omega/relativity/contracts.mjs';
import { assertionDigest,recordDigest } from '../../src/omega/relativity/knowledge.mjs';

export function sample({now=1700000000000,tenant='sandbox',policy='v1',scope='simulation',
    payload={quantity:84,duration:2},artifact=hash(payload),revision='local',principal='goliath-os'}={}){
  const validUntil=now+120000;
  const objectives=['speed','economy','quality'];
  const context={version:'1',technical:'node22',environmental:'test',organizational:'local',tenant,
    task:'compare',userObjective:'evaluate',modelCapability:'rate',hardwareCapability:'cpu',
    availableMiB:512,deadlineMs:200,providers:['cpu','local'],securityLevel:5,temporal:now};
  const policySnapshot={version:policy,tenant,principal,scope,minSecurity:7,maxUnits:1,minOrigins:1,
    validUntil,privacy:'MINIMIZED',environment:'SANDBOX',finance:false};
  const fact={id:'c1',kind:'OBSERVED_FACT',subject:'input',predicate:'digest',value:artifact,
    dependencies:[],references:['e1'],critical:true};
  const evidence={id:'e1',source:'host',origin:'local-measurement',revision,claimId:fact.id,
    assertionDigest:assertionDigest(fact),stance:'SUPPORTS',artifactDigest:artifact,
    observedAt:now,sourceUpdatedAt:now,issuedAt:now,validFrom:now,reviewAfter:now+90000,validUntil};
  const action={id:'primary',scope,payloadDigest:hash(payload),units:1,memoryMiB:256,latencyMs:10,
    provider:'cpu',security:9,utilities:[10,3,8]};
  const input={schemaVersion:version,traceId:'local-1',tenantId:tenant,principalId:principal,taskId:'compare',
    candidateAction:action,alternativeActions:[{...action,id:'fallback',memoryMiB:32,latencyMs:22,provider:'local',utilities:[4,9,6]},
      {...action,id:'insecure',security:1,utilities:[100,100,100]}],
    evidenceReferences:[evidence],factualClaims:[fact],
    assumptions:[{...fact,id:'a1',kind:'ASSUMPTION',subject:'provider',predicate:'steady',value:'yes',references:[],critical:false}],
    hypotheses:[],unresolvedUnknowns:[],context,objectives,preferenceWeights:[5,1,1],
    modelIdentity:'declared-utilities',algorithmVersion:'weighted-v1',policySnapshot,
    uncertainty:{state:'UNKNOWN',reason:'future-load'},resourceBudget:{units:1,maxScenarios:32,maxMs:2500},
    createdAt:now,validUntil,
    perspectives:lenses.map((id,i)=>({id,objectives,weights:[[3,1,2],[1,1,4],[6,1,1],[1,2,4],[1,6,1],
      [2,2,2],[2,4,3],[4,1,3],[1,1,5],[1,3,1]][i],minSecurity:i===1?9:7,criteria:'declared-utility',limitations:'sandbox-only'}))};
  const host={principal,tenant,policyDigest:hash(policySnapshot),pins:[recordDigest(tenant,evidence)]};
  return {input,d:seal(input),host,now};
}
