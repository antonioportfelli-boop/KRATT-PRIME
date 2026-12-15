import test from 'node:test';
import assert from 'node:assert/strict';
import { verifyCrfOmegaJournalInclusion } from '../src/omega/sovereign-crf-journal.mjs';
import { digestCanonicalRequest } from '../../kratt-core/src/canonical-request.mjs';

const hash=value=>digestCanonicalRequest(value,{maxBytes:32768}).digest;
function fixture(){
  const settlement={reservationId:'omega2:reserved:abc',accountId:'sandbox-tenant',units:1,
    status:'COMMITTED',committedAt:1797350000000,resultDigest:hash({value:84}),authorityDigest:'sha256:'+'a'.repeat(64)};
  const base={schema:'3xt-omega-phase2-receipt/v1',taskId:'task-1',correlationId:'corr-1',
    causationId:null,idempotencyKey:'task-1',principalId:'goliath-os',policyVersion:'v1',
    capabilityId:'rate',capabilityVersion:'v1',sourceCommit:'b'.repeat(40),
    inputDigest:hash({quantity:84}),requestDigest:hash({taskId:'task-1'}),
    authority:{credentialDigest:settlement.authorityDigest,policyDecisionDigest:'sha256:'+'c'.repeat(64),
      issuer:'sandbox',keyId:'key-1',signedCredential:true},
    result:{value:84},resultDigest:hash({value:84}),settlement,
    settlementDigest:hash(settlement),planDigest:'sha256:'+'d'.repeat(64),
    verification:{method:'CANONICAL_RESULT_AND_DURABLE_BINDINGS',signed:false,level:'DOCUMENTED_ONLY'}};
  const receipt={...base,receiptDigest:hash(base)};
  const evidenceBase={schema:'3xt-omega-phase2-evidence/v1',receiptDigest:receipt.receiptDigest,
    sourceCommit:receipt.sourceCommit,requestDigest:receipt.requestDigest,
    authorityDigest:settlement.authorityDigest,settlementDigest:receipt.settlementDigest,
    recordedAt:new Date(settlement.committedAt).toISOString(),signed:false};
  const evidence={...evidenceBase,contentDigest:hash(evidenceBase)};
  const value={reservationId:settlement.reservationId,taskId:receipt.taskId,requestDigest:receipt.requestDigest,
    receipt,evidence,settledAt:settlement.committedAt};
  const row={id:'settled-entry',key:'omega2-settled-v1',sequence:1,hash:'e'.repeat(64),value};
  const journalReader={schema:'omega-journal-reader/v1',journalId:settlement.accountId,readAll:async()=>[row]};
  return {receipt,evidence,row,journalReader};
}
test('FTC journal inclusion verifies the actual bound settlement projection',async()=>{
  const f=fixture(),result=await verifyCrfOmegaJournalInclusion(f);
  assert.equal(result.status,'OMEGA_JOURNAL_INCLUSION_VERIFIED');
  assert.equal(result.journalInclusionVerified,true);
  assert.equal(result.journalEntryId,f.row.id);
});
test('FTC journal inclusion rejects wrong-account and writer-shaped readers',async()=>{
  const f=fixture();
  assert.equal((await verifyCrfOmegaJournalInclusion({...f,journalReader:{...f.journalReader,put:async()=>({ok:true})}})).status,'BLOCKED');
  assert.equal((await verifyCrfOmegaJournalInclusion({...f,journalReader:{...f.journalReader,journalId:'other-account'}})).status,'BLOCKED');
});
test('FTC journal inclusion rejects modified receipt and duplicate settlement rows',async()=>{
  const f=fixture(),altered={...f.receipt,taskId:'other-task'};
  assert.equal((await verifyCrfOmegaJournalInclusion({...f,receipt:altered})).status,'BLOCKED');
  assert.equal((await verifyCrfOmegaJournalInclusion({...f,journalReader:{...f.journalReader,readAll:async()=>[f.row,f.row]}})).status,'BLOCKED');
});
