import { digest, exact, validWindow, within } from './sovereign-cia-trust.mjs';
import { createPostgresNonceLedger } from './sovereign-nonce-ledger.mjs';
import { POLICY_KIND, verifyExecutionAttestation } from './sovereign-execution-attestation.mjs';

export const APPROVAL_KIND = 'sovereign-sandbox-approval-v1';
const approvalFields = ['version','keyId','tenant','requestId','challenge','nonceId','operation','trustRevision',
  'attestationDigest','decision','issuedAt','expiresAt'];
const outcome = status => Object.freeze({status,productionAdmission:'DENY',runtimeVerified:false,
  admission:status === 'AUTHORIZED' ? 'SANDBOX_VERIFY_ONLY' : 'DENY'});
const deny = outcome('DENY');

function approved(statement,n,evidence,h,now) {
  const b = statement?.body;
  return exact(statement,['body','signature']) && exact(b,approvalFields) &&
    b.version === APPROVAL_KIND && b.decision === 'APPROVE_SANDBOX_VERIFICATION' &&
    b.attestationDigest === evidence.attestationDigest && b.operation === 'sandbox.verify' &&
    ['tenant','requestId','challenge','nonceId','operation','trustRevision'].every(k=>b[k] === n[k]) &&
    validWindow(b,now) && within(b,n) && h.trust.verify(APPROVAL_KIND,statement,
      {tenant:h.tenant,component:'ARHIDEKT',sourceSha:h.rootSourceSha,now}) === true;
}

// Construct per request in a trusted composition root. No caller-provided
// verdict, ledger or approval callback can replace any of these checks.
export function createRuntimeAuthorization(host) {
  async function decide(mode,input,approval) {
    try {
      const h = {...host,policy:structuredClone(host.policy),oidcKey:{...host.oidcKey}};
      if (!(input?.ci?.artifact instanceof Uint8Array) || input.ci.artifact.byteLength > 16*1024*1024) return deny;
      const request = structuredClone(input);
      const nonce = request.nonce;
      const grant = structuredClone(approval);
      const n = nonce.body;
      const current = () => ['trust','tenant','requestId','challenge','rootSourceSha','evidenceSourceSha',
        'minimumRevision','pool'].every(k=>host[k] === h[k]) && host.oidcKey.revoked === false &&
        host.oidcKey.publicKey === h.oidcKey.publicKey && host.oidcKey.kid === h.oidcKey.kid &&
        host.oidcKey.issuer === h.oidcKey.issuer && digest(POLICY_KIND,host.policy) === n.policyDigest;
      const ledger = createPostgresNonceLedger(h);
      const evidence = await verifyExecutionAttestation(request,h);
      if (evidence.status !== 'EVIDENCE_VERIFIED' || !current()) return deny;
      if (mode === 'verify') return outcome('EVIDENCE_VERIFIED');
      if (mode === 'eligible') {
        const state = await ledger.checkBinding(nonce);
        return state.status === 'BOUND' && current() && Date.now() < evidence.expiresAt ?
          outcome('AUTHORIZATION_ELIGIBLE') : deny;
      }
      if (!approved(grant,n,evidence,h,Date.now())) return deny;
      const deadline = Math.min(grant.body.expiresAt,evidence.expiresAt);
      const result = await ledger.consume(nonce,evidence.executionDigest,deadline);
      // Conservative after an ambiguous commit, trust rotation or slow lock wait.
      if (result.status !== 'CONSUMED' || Date.now() >= deadline || !current()) return deny;
      return outcome('AUTHORIZED');
    } catch { return deny; }
  }
  return Object.freeze({
    verify: request => decide('verify',request),
    eligible: request => decide('eligible',request),
    authorize: (request,approval) => decide('authorize',request,approval)
  });
}
