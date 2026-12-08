import { KeyObject, verify } from 'node:crypto';
import { computeEvidenceCardDigest } from '../../kratt-core/src/evidence-integrity.mjs';

export const OUTBOX_ATTESTATION_SCHEMA = 'kratt-outbox-evidence-attestation/v1';
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const DIGEST = /^sha256:[a-f0-9]{64}$/;
const eventType = 'outbox.outcome.verified';

/** Server-only read adapter. Key lookup and trusted root/branch are supplied at
 * composition, not chosen by an outcome. The private signing key stays with
 * the independent verifier; this process does not sign or persist evidence. */
export function createDurableOutboxEvidenceAdapter({ repository, verifierId, trustedKey, rootId, branchId } = {}) {
  if (typeof repository?.readCard !== 'function' ||
      ![verifierId, rootId, branchId].every(value => typeof value === 'string' && ID.test(value)) ||
      !(trustedKey instanceof KeyObject) || trustedKey.type !== 'public' || trustedKey.asymmetricKeyType !== 'ed25519') {
    throw new TypeError('DURABLE_OUTBOX_EVIDENCE_CONFIGURATION_INVALID');
  }

  return async function verifyEvidence({ binding, proof } = {}) {
    try {
      if (!binding || !proof || !DIGEST.test(proof.bindingDigest ?? '') ||
          computeEvidenceCardDigest(binding) !== proof.bindingDigest) return false;
      const card = await repository.readCard(proof.evidenceId);
      if (!card || card.schemaVersion !== 'kratt-eck-card/v1' || card.cardId !== proof.evidenceId ||
          card.rootId !== rootId || card.branchId !== branchId ||
          card.contentDigest !== proof.evidenceDigest) return false;
      const event = card.evidence;
      if (event?.eventType !== eventType || event.decision !== 'VERIFIED' || event.eventId !== card.cardId ||
          event.actorId !== verifierId || event.actorId === binding.principalRef || event.subject !== binding.taskId ||
          event.artifactDigest !== binding.responseDigest || event.metadata?.bindingDigest !== proof.bindingDigest ||
          typeof event.metadata?.signature !== 'string' || !/^[a-f0-9]{128}$/.test(event.metadata.signature)) return false;
      const attestationDigest = computeEvidenceCardDigest({
        schemaVersion: OUTBOX_ATTESTATION_SCHEMA, rootId, branchId, verifierId,
        evidenceId: card.cardId, bindingDigest: proof.bindingDigest,
      });
      return verify(null, Buffer.from(attestationDigest, 'utf8'), trustedKey, Buffer.from(event.metadata.signature, 'hex'));
    } catch {
      return false;
    }
  };
}
