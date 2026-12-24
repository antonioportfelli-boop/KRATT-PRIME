import { createHash, sign, verify } from 'node:crypto';
import { verifyFrameSourceGenomeObservation } from './source-genome-frame-observation-v20.mjs';

export const FRAME9_HOST_OBSERVATION_SCHEMA = '3xtrinity.frame9-host-observation/v1';
export const FRAME9_HOST_OBSERVATION_KIND = 'frame9-host-observation-v1';
const SOURCE_SCHEMA = 'frame-source-genome-observation/v1';
const SHA40 = /^[a-f0-9]{40}$/;
const SHA64 = /^[a-f0-9]{64}$/;
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/;
const NONCE = /^[A-Za-z0-9_-]{32,128}$/;
const ARCH = new Set(['x86_64', 'aarch64', 'arm64', 'armv7l', 'i386', 'i686',
  'riscv64', 'ppc64le', 's390x', 'unknown']);
const PRODUCER_FIELDS = ['provider', 'repositoryId', 'fullName', 'commitSha', 'treeSha', 'manifestSha256'];
const HOST_FIELDS = ['schemaVersion', 'platform', 'architecture', 'logicalCpus',
  'totalMemoryMiB', 'availableMemoryMiB', 'procfsAccessible', 'sysfsAccessible', 'observedAt'];
const BODY_FIELDS = ['schema', 'eventType', 'issuer', 'keyId', 'producer', 'correlationId',
  'nonce', 'replayKey', 'observedAt', 'hostObservation', 'sourceEvidence', 'evidenceRef',
  'runtimeAuthority', 'dispatchAllowed', 'executionAllowed', 'settlementAllowed', 'productionAdmission'];

const fail = code => { throw new TypeError(code); };
const isRecord = value => value !== null && typeof value === 'object' &&
  !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;
const exact = (value, fields) => isRecord(value) &&
  Reflect.ownKeys(value).length === fields.length &&
  Reflect.ownKeys(value).every(key => typeof key === 'string' && fields.includes(key) &&
    Object.getOwnPropertyDescriptor(value, key)?.enumerable === true &&
    Object.hasOwn(Object.getOwnPropertyDescriptor(value, key) ?? {}, 'value')) &&
  fields.every(field => Object.hasOwn(value, field));
const canonical = value => {
  if (value === null || typeof value !== 'object') {
    const encoded = JSON.stringify(value);
    if (typeof encoded !== 'string') fail('FRAME9_CANONICAL_VALUE_INVALID');
    return encoded;
  }
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (!isRecord(value)) fail('FRAME9_CANONICAL_VALUE_INVALID');
  return '{' + Object.keys(value).sort()
    .map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}';
};
const sha256 = value => createHash('sha256').update(value, 'utf8').digest('hex');
const validTime = value => Number.isSafeInteger(value) && value > 0 && value <= 9999999999999;
const validPin = pin => exact(pin, PRODUCER_FIELDS) &&
  pin.provider === 'github' &&
  pin.repositoryId === '1408364881' &&
  pin.fullName === 'antonioportfelli-boop/FRAME.9' &&
  SHA40.test(pin.commitSha) && SHA40.test(pin.treeSha) && SHA64.test(pin.manifestSha256);
const sameProducer = (a, b) => PRODUCER_FIELDS.every(field => a?.[field] === b?.[field]);
const replayKeyFor = ({ producer, issuer, keyId, nonce, correlationId }) =>
  sha256(canonical({ producer, issuer, keyId, nonce, correlationId }));

function validateHostObservation(value, observedAt) {
  if (!exact(value, HOST_FIELDS) || value.schemaVersion !== 'frame9-host-observation/v1' ||
      value.platform !== 'linux' || !ARCH.has(value.architecture) ||
      value.observedAt !== observedAt ||
      !(value.logicalCpus === null || (Number.isSafeInteger(value.logicalCpus) &&
        value.logicalCpus >= 1 && value.logicalCpus <= 65536)) ||
      !(value.totalMemoryMiB === null || (Number.isSafeInteger(value.totalMemoryMiB) &&
        value.totalMemoryMiB >= 0)) ||
      !(value.availableMemoryMiB === null || (Number.isSafeInteger(value.availableMemoryMiB) &&
        value.availableMemoryMiB >= 0)) ||
      (value.totalMemoryMiB !== null && value.availableMemoryMiB !== null &&
        value.availableMemoryMiB > value.totalMemoryMiB) ||
      typeof value.procfsAccessible !== 'boolean' || typeof value.sysfsAccessible !== 'boolean') {
    fail('FRAME9_HOST_OBSERVATION_INVALID');
  }
  return value;
}

/**
 * Create a canonical signed envelope for a minimized, non-identifying FRAME.9
 * host observation. The source-genome statement is separately signed by the
 * source-observation key; this envelope is signed by the enrolled host key.
 */
export function createFrame9HostObservationEnvelope({
  producer, issuer, keyId, correlationId, nonce, observedAt,
  hostObservation, sourceEvidence, privateKey,
} = {}) {
  if (!validPin(producer)) fail('FRAME9_PRODUCER_PIN_INVALID');
  if (typeof issuer !== 'string' || !ID.test(issuer) ||
      typeof keyId !== 'string' || !ID.test(keyId)) fail('FRAME9_SIGNER_ID_INVALID');
  if (typeof correlationId !== 'string' || !ID.test(correlationId) ||
      typeof nonce !== 'string' || !NONCE.test(nonce)) fail('FRAME9_NONCE_OR_CORRELATION_INVALID');
  if (!validTime(observedAt)) fail('FRAME9_OBSERVED_AT_INVALID');
  if (privateKey?.type !== 'private' || privateKey.asymmetricKeyType !== 'ed25519')
    fail('FRAME9_HOST_SIGNING_KEY_INVALID');
  if (!exact(sourceEvidence, ['body', 'signature']) ||
      sourceEvidence.body?.schema !== SOURCE_SCHEMA ||
      !SHA64.test(sourceEvidence.body?.evidenceDigest ?? '') ||
      typeof sourceEvidence.signature !== 'string' ||
      !/^[A-Za-z0-9_-]+$/.test(sourceEvidence.signature) ||
      sourceEvidence.body?.observedAt !== observedAt ||
      sourceEvidence.body?.repositoryId !== producer.repositoryId ||
      sourceEvidence.body?.commitSha !== producer.commitSha ||
      sourceEvidence.body?.treeSha !== producer.treeSha ||
      sourceEvidence.body?.manifestSha256 !== producer.manifestSha256) {
    fail('FRAME9_SOURCE_EVIDENCE_BINDING_INVALID');
  }
  validateHostObservation(hostObservation, observedAt);

  const body = Object.freeze({
    schema: FRAME9_HOST_OBSERVATION_SCHEMA,
    eventType: 'frame9.host.observed',
    issuer,
    keyId,
    producer: Object.freeze({ ...producer }),
    correlationId,
    nonce,
    replayKey: replayKeyFor({ producer, issuer, keyId, nonce, correlationId }),
    observedAt,
    hostObservation: Object.freeze({ ...hostObservation }),
    sourceEvidence: Object.freeze({
      body: Object.freeze({ ...sourceEvidence.body }),
      signature: sourceEvidence.signature,
    }),
    evidenceRef: Object.freeze({
      type: SOURCE_SCHEMA,
      digest: sourceEvidence.body.evidenceDigest,
    }),
    runtimeAuthority: 'NONE',
    dispatchAllowed: false,
    executionAllowed: false,
    settlementAllowed: false,
    productionAdmission: 'DENY',
  });
  const signature = sign(null, Buffer.from(canonical(body), 'utf8'), privateKey).toString('base64url');
  return Object.freeze({ body, signature });
}

/**
 * Verify producer pin, independent source attestation, fresh host payload,
 * anti-replay binding, Ed25519 host signature, and non-authoritative boundary.
 */
export function verifyFrame9HostObservationEnvelope({
  envelope, expectedProducer, sourcePublicKey, trustedHostKeys,
  now = Date.now(), maxAgeMs = 60000,
} = {}) {
  const errors = [];
  if (!validPin(expectedProducer)) errors.push('FRAME9_EXPECTED_PRODUCER_PIN_INVALID');
  if (!validTime(now) || !Number.isSafeInteger(maxAgeMs) || maxAgeMs < 1 || maxAgeMs > 300000)
    errors.push('FRAME9_CLOCK_CONFIG_INVALID');
  if (!exact(envelope, ['body', 'signature']) || !exact(envelope.body, BODY_FIELDS)) {
    errors.push('FRAME9_ENVELOPE_SHAPE_INVALID');
    return Object.freeze({ valid: false, errors: Object.freeze(errors) });
  }
  const body = envelope.body;
  if (body.schema !== FRAME9_HOST_OBSERVATION_SCHEMA || body.eventType !== 'frame9.host.observed')
    errors.push('FRAME9_SCHEMA_INVALID');
  if (!validPin(body.producer) || !validPin(expectedProducer) ||
      !sameProducer(body.producer, expectedProducer)) errors.push('FRAME9_PRODUCER_PIN_MISMATCH');
  if (typeof body.issuer !== 'string' || !ID.test(body.issuer) ||
      typeof body.keyId !== 'string' || !ID.test(body.keyId)) errors.push('FRAME9_SIGNER_ID_INVALID');
  if (typeof body.correlationId !== 'string' || !ID.test(body.correlationId) ||
      typeof body.nonce !== 'string' || !NONCE.test(body.nonce)) errors.push('FRAME9_NONCE_OR_CORRELATION_INVALID');
  if (!validTime(body.observedAt) || !validTime(now) || body.observedAt > now ||
      !Number.isSafeInteger(maxAgeMs) || maxAgeMs < 1 || now - body.observedAt > maxAgeMs)
    errors.push('FRAME9_OBSERVATION_STALE');
  if (body.runtimeAuthority !== 'NONE' || body.dispatchAllowed !== false ||
      body.executionAllowed !== false || body.settlementAllowed !== false ||
      body.productionAdmission !== 'DENY') errors.push('FRAME9_AUTHORITY_BOUNDARY_INVALID');

  try {
    validateHostObservation(body.hostObservation, body.observedAt);
  } catch {
    errors.push('FRAME9_HOST_OBSERVATION_INVALID');
  }

  const expectedReplayKey = (() => {
    try { return replayKeyFor(body); } catch { return null; }
  })();
  if (!SHA64.test(body.replayKey ?? '') || body.replayKey !== expectedReplayKey)
    errors.push('FRAME9_REPLAY_KEY_INVALID');

  if (!exact(body.evidenceRef, ['type', 'digest']) ||
      body.evidenceRef.type !== SOURCE_SCHEMA ||
      !SHA64.test(body.evidenceRef.digest ?? '') ||
      body.evidenceRef.digest !== body.sourceEvidence?.body?.evidenceDigest)
    errors.push('FRAME9_EVIDENCE_REFERENCE_INVALID');

  const sourceResult = verifyFrameSourceGenomeObservation({
    observation: body.sourceEvidence,
    expectedPin: expectedProducer,
    publicKey: sourcePublicKey,
    now,
    maxAgeMs,
  });
  if (!sourceResult.valid) errors.push('FRAME9_SOURCE_EVIDENCE_INVALID');

  const trusted = Array.isArray(trustedHostKeys)
    ? trustedHostKeys.find(item => item?.issuer === body.issuer && item?.keyId === body.keyId)
    : null;
  if (!trusted || trusted.publicKey?.type !== 'public' ||
      trusted.publicKey.asymmetricKeyType !== 'ed25519') {
    errors.push('FRAME9_HOST_TRUST_KEY_NOT_FOUND');
  } else if (typeof envelope.signature !== 'string' ||
      !/^[A-Za-z0-9_-]+$/.test(envelope.signature)) {
    errors.push('FRAME9_HOST_SIGNATURE_INVALID');
  } else {
    let signed = false;
    try {
      signed = verify(null, Buffer.from(canonical(body), 'utf8'), trusted.publicKey,
        Buffer.from(envelope.signature, 'base64url'));
    } catch { signed = false; }
    if (!signed) errors.push('FRAME9_HOST_SIGNATURE_INVALID');
  }

  return Object.freeze({
    valid: errors.length === 0,
    errors: Object.freeze(errors),
    replayKey: body.replayKey,
    correlationId: body.correlationId,
    evidenceDigest: body.evidenceRef?.digest,
    observedAt: body.observedAt,
    authority: Object.freeze({
      runtimeAuthority: body.runtimeAuthority,
      dispatchAllowed: body.dispatchAllowed,
      executionAllowed: body.executionAllowed,
      settlementAllowed: body.settlementAllowed,
      productionAdmission: body.productionAdmission,
    }),
  });
}

/** Verify and append one receipt; replay is rejected before the journal write. */
export async function recordFrame9HostObservation(store, envelope, trust) {
  if (!store || typeof store.readAll !== 'function' || typeof store.put !== 'function')
    fail('FRAME9_OMEGA_STORE_REQUIRED');
  const verification = verifyFrame9HostObservationEnvelope({ envelope, ...trust });
  if (!verification.valid) fail('FRAME9_OBSERVATION_INVALID:' + verification.errors.join(','));
  const existing = await store.readAll();
  if (existing.some(row => row.key === FRAME9_HOST_OBSERVATION_KIND &&
      row.value?.replayKey === verification.replayKey)) fail('FRAME9_OBSERVATION_REPLAY');

  const value = Object.freeze({
    schema: FRAME9_HOST_OBSERVATION_SCHEMA,
    replayKey: verification.replayKey,
    correlationId: verification.correlationId,
    evidenceDigest: verification.evidenceDigest,
    observedAt: verification.observedAt,
    verification: 'VERIFIED_BY_TRUSTED_ED25519_KEYS',
    authority: verification.authority,
    envelope,
  });
  const result = await store.put({
    idempotencyKey: 'frame9:' + verification.replayKey,
    key: FRAME9_HOST_OBSERVATION_KIND,
    value,
  });
  if (result?.duplicate === true) fail('FRAME9_OBSERVATION_REPLAY');
  return Object.freeze({
    state: 'RECORDED',
    idempotent: false,
    sequence: result.sequence,
    replayKey: verification.replayKey,
    correlationId: verification.correlationId,
    evidenceDigest: verification.evidenceDigest,
    dispatchAllowed: false,
    productionAdmission: 'DENY',
  });
}
