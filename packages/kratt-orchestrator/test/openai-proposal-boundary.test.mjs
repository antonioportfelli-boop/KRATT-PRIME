import test from 'node:test';
import assert from 'node:assert/strict';
import { createOpenAIProposalBoundary } from '../src/openai-proposal-boundary.mjs';

const request = {taskId:'task-1',model:'test-model',input:'Summarize approved fixture.'};
const good = {status:'completed',output:[{type:'message',role:'assistant',content:[{type:'output_text',text:'A proposal.'}]}],usage:{input_tokens:12,output_tokens:4}};
const fixture = (overrides = {}) => {
  let sent = 0;
  const boundary = createOpenAIProposalBoundary({
    liveEnabled:true, allowedModels:['test-model'], maxCalls:2,
    verifyApproval:async () => true, resolveKey:async () => 'fixture-key',
    transport:async (url, opts) => {
      sent++;
      assert.equal(url,'https://api.openai.com/v1/responses');
      assert.equal(opts.redirect,'error');
      const body=JSON.parse(opts.body);
      assert.equal(body.store,false);
      assert.equal(body.max_output_tokens,512);
      assert.equal(Object.hasOwn(body,'tools'),false);
      return Response.json(good);
    }, ...overrides
  });
  const grant = (r=request,id='grant-1') => ({
    id,requestDigest:boundary.describe(r).requestDigest,expiresAt:Date.now()+60000
  });
  return {boundary,grant,sent:()=>sent};
};
test('default denies without touching transport', async () => {
  const {boundary,grant,sent}=fixture({liveEnabled:false});
  assert.equal((await boundary.propose(request,grant())).reason,'LIVE_DISABLED');
  assert.equal(sent(),0);
});
test('exact approval binds the whole input, and is single-use', async () => {
  const {boundary,grant,sent}=fixture();
  const g=grant();
  assert.equal((await boundary.propose({...request,input:'changed'},g)).reason,'EXACT_APPROVAL_REQUIRED');
  const r=await boundary.propose(request,g);
  assert.equal(r.decision,'PROPOSAL_ONLY');
  assert.equal(r.executionAuthority,false);
  assert.equal(r.receipt.executionAuthority,false);
  assert.match(r.receiptDigest,/^[a-f0-9]{64}$/);
  assert.equal((await boundary.propose(request,g)).reason,'LOCAL_BUDGET_OR_REPLAY');
  assert.equal(sent(),1);
});
test('unverified approval and secret-shaped input never reach provider', async () => {
  const {boundary,grant,sent}=fixture({verifyApproval:()=>false});
  assert.equal((await boundary.propose(request,grant())).reason,'APPROVAL_UNVERIFIED');
  assert.equal((await boundary.propose({...request,input:'sk-abcdefghijklmnop'},grant())).reason,'REQUEST_INVALID');
  assert.equal(sent(),0);
});
test('concurrent grants cannot exceed process budget', async () => {
  const {boundary,grant,sent}=fixture({maxCalls:1});
  const result=await Promise.all([boundary.propose(request,grant()),boundary.propose(request,grant(request,'grant-2'))]);
  assert.equal(result.filter(r=>r.decision==='PROPOSAL_ONLY').length,1);
  assert.equal(sent(),1);
});
test('tool outputs, incomplete results and invalid usage fail closed', async () => {
  for (const body of [
    {...good,output:[{type:'function_call',name:'execute'}]},
    {...good,status:'incomplete'},
    {...good,usage:{input_tokens:1,output_tokens:99999}}
  ]) {
    const {boundary,grant}=fixture({transport:async()=>Response.json(body)});
    assert.equal((await boundary.propose(request,grant())).decision,'BLOCKED');
  }
});
test('HTTP failure consumes slot, does not expose body or retry', async () => {
  let requests=0;
  const {boundary,grant}=fixture({transport:async()=>{requests++;return new Response('private provider error',{status:429});}});
  const r=await boundary.propose(request,grant());
  assert.equal(r.reason,'PROVIDER_HTTP_429');
  assert.equal(JSON.stringify(r).includes('private provider error'),false);
  assert.equal(requests,1);
  assert.equal(boundary.status().calls,1);
});
test('unapproved models, extra fields, and expired grants fail closed', async () => {
  const {boundary,grant,sent}=fixture();
  assert.equal((await boundary.propose({...request,model:'other'},grant())).reason,'REQUEST_INVALID');
  assert.equal((await boundary.propose({...request,tools:[]},grant())).reason,'REQUEST_INVALID');
  assert.equal((await boundary.propose(request,{...grant(),expiresAt:0})).reason,'EXACT_APPROVAL_REQUIRED');
  assert.equal(sent(),0);
});
