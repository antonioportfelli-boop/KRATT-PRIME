import { exact, isId } from './sovereign-cia-trust.mjs';
import { verifyExecutionAttestation } from './sovereign-execution-attestation.mjs';

export const EXCHANGE_KIND = 'sovereign-proof-exchange-v1';
export const PROOF_COMPONENTS = Object.freeze(['kratt-prime','frame-9','steel','aura','goliath-os','trinity-edge','pandora']);

// Reviewed repository identities only. These pins restrict host selections,
// never choose a branch, issuer, commit or release on the host's behalf.
const inspected = new Map([
  ['kratt-prime',['github','1440426380','antonioportfelli-boop/KRATT-PRIME']],
  ['frame-9',['github','1408364881','antonioportfelli-boop/FRAME.9']],
  ['steel',['github','1368970656','3XTRINITY-CORPORATION-AND-SOFTWARE/STEEL-3XTRINITY-CORPORATION-OFFICIAL-APP-']],
  ['aura',['github','1373705973','3XTRINITY-CORPORATION-AND-SOFTWARE/AURA-3XTRINITY-CORPORATION-SOFTWARE-OFFICIAL-visualizer-programm']],
  ['goliath-os',['gitlab','86121543','goliath-os1/goliath-os']]
]);
const denied = Object.freeze({status:'DENY',admission:'DENY',productionAdmission:'DENY'});
const envelopeFields = ['version','componentId','attestation','nonce','engineering'];

// No bearer tokens or credentials on the wire. Each recipient obtains provider
// evidence independently, with a local sidecar containing the JWT and archive.
// Same request and challenge, separate manifests, nonces and issuer trust roots.
export async function verifyFederatedProofs(envelopes,bindings) {
  try {
    if (!Array.isArray(envelopes) || !Array.isArray(bindings) || !envelopes.length ||
        envelopes.length !== bindings.length || envelopes.length > PROOF_COMPONENTS.length) return denied;
    const incoming = structuredClone(envelopes);
    const selected = new Map();
    const seen = new Set();
    const nonces = new Set();
    const first = bindings[0].host;
    for (const {host,ci} of bindings) {
      const {componentId,ciPin:p} = host.policy;
      const expected = inspected.get(componentId);
      if (!expected || selected.has(componentId) || !isId(host.tenant) ||
          !['tenant','requestId','challenge'].every(k=>first[k] === host[k]) ||
          p.provider !== expected[0] || p.repositoryId !== expected[1] || p.repositoryPath !== expected[2]) return denied;
      selected.set(componentId,{host,ci});
    }
    const proofs = [];
    for (const item of incoming) {
      if (!exact(item,envelopeFields) || item.version !== EXCHANGE_KIND || !selected.has(item.componentId) ||
          seen.has(item.componentId) || nonces.has(item.nonce.body.nonceId)) return denied;
      seen.add(item.componentId);
      nonces.add(item.nonce.body.nonceId);
      const {attestation,nonce,engineering,componentId} = item;
      const {host,ci} = selected.get(componentId);
      const verified = await verifyExecutionAttestation({attestation,nonce,engineering,ci},host);
      if (verified.status !== 'EVIDENCE_VERIFIED') return denied;
      proofs.push(Object.freeze({componentId,issuer:verified.ci.issuer,keyId:attestation.body.keyId,
        trustRevision:attestation.body.trustRevision,attestationDigest:verified.attestationDigest,
        expiresAt:verified.expiresAt,original:Object.freeze({body:Object.freeze(attestation.body),
          signature:attestation.signature})}));
    }
    if (proofs.some(p=>Date.now() >= p.expiresAt)) return denied;
    return Object.freeze({status:'EVIDENCE_VERIFIED',proofs:Object.freeze(proofs),
      admission:'DENY',productionAdmission:'DENY'});
  } catch { return denied; }
}
