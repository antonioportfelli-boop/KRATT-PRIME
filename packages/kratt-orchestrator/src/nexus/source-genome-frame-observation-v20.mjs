import { createHash, verify } from 'node:crypto';

export const FRAME_SOURCE_GENOME_SCHEMA = 'frame-source-genome-observation/v1';
export const FRAME_SOURCE_REPOSITORY_ID = '1408364881';
export const FRAME_SOURCE_REPOSITORY_NAME = 'antonioportfelli-boop/FRAME.9';
const SHA = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const SHA256 = /^[a-f0-9]{64}$/;
const isRecord = value => value !== null && typeof value === 'object' &&
  !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;
const exact = (value, fields) => isRecord(value) &&
  Reflect.ownKeys(value).length === fields.length &&
  fields.every(field => {
    const descriptor = Object.getOwnPropertyDescriptor(value, field);
    return descriptor?.enumerable === true && Object.hasOwn(descriptor, 'value');
  }) &&
  Reflect.ownKeys(value).every(field => typeof field === 'string' && fields.includes(field));
const validTime = value => Number.isSafeInteger(value) && value >= 0 && value <= 9999999999999;
const canonical = value => {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (!isRecord(value)) throw new TypeError('FRAME_SOURCE_CANONICAL_VALUE_INVALID');
  return '{' + Object.keys(value).sort()
    .map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}';
};
const digest = value => createHash('sha256').update(value, 'utf8').digest('hex');
const PIN_FIELDS = ['provider','repositoryId','fullName','commitSha','treeSha','manifestSha256'];
const BODY_FIELDS = [
  'schema','component','observationType','provider','repositoryId','fullName',
  'commitSha','treeSha','manifestSha256','observedAt','workspaceClean',
  'runtimeAuthority','dispatchAllowed','executionAllowed','settlementAllowed',
  'productionAdmission','evidenceDigest',
];

function validPin(pin) {
  return exact(pin, PIN_FIELDS) &&
    pin.provider === 'github' &&
    pin.repositoryId === FRAME_SOURCE_REPOSITORY_ID &&
    pin.fullName === FRAME_SOURCE_REPOSITORY_NAME &&
    SHA.test(pin.commitSha) && SHA.test(pin.treeSha) &&
    SHA256.test(pin.manifestSha256);
}

function withoutEvidenceDigest(body) {
  return Object.fromEntries(Object.entries(body).filter(([field]) => field !== 'evidenceDigest'));
}

/**
 * Verify a FRAME.9 host source observation against an independently trusted registry pin.
 * The signature proves the configured observer signed the claim; the pin and actual host
 * measurement must be supplied by an authority independent of the statement itself.
 */
export function verifyFrameSourceGenomeObservation({
  observation,
  expectedPin,
  publicKey,
  now = Date.now(),
  maxAgeMs = 60_000,
} = {}) {
  const errors = [];
  if (!validPin(expectedPin)) errors.push('FRAME_SOURCE_EXPECTED_PIN_INVALID');
  if (publicKey?.type !== 'public' || publicKey.asymmetricKeyType !== 'ed25519')
    errors.push('FRAME_SOURCE_VERIFICATION_KEY_INVALID');
  if (!exact(observation, ['body','signature']) || !exact(observation.body, BODY_FIELDS)) {
    errors.push('FRAME_SOURCE_OBSERVATION_SHAPE_INVALID');
    return Object.freeze({ valid: false, errors: Object.freeze(errors) });
  }
  const body = observation.body;
  if (body.schema !== FRAME_SOURCE_GENOME_SCHEMA ||
      body.component !== 'FRAME.9' ||
      body.observationType !== 'LOCAL_SOURCE_GENOME_MATCH' ||
      body.provider !== expectedPin.provider ||
      body.repositoryId !== expectedPin.repositoryId ||
      body.fullName !== expectedPin.fullName ||
      body.commitSha !== expectedPin.commitSha ||
      body.treeSha !== expectedPin.treeSha ||
      body.manifestSha256 !== expectedPin.manifestSha256 ||
      body.workspaceClean !== true) errors.push('FRAME_SOURCE_PIN_MISMATCH');
  if (body.runtimeAuthority !== 'NONE' ||
      body.dispatchAllowed !== false || body.executionAllowed !== false ||
      body.settlementAllowed !== false || body.productionAdmission !== 'DENY')
    errors.push('FRAME_SOURCE_AUTHORITY_BOUNDARY_INVALID');
  if (!validTime(body.observedAt) || !validTime(now) ||
      !Number.isSafeInteger(maxAgeMs) || maxAgeMs < 0 ||
      body.observedAt > now || now - body.observedAt > maxAgeMs)
    errors.push('FRAME_SOURCE_OBSERVATION_STALE');

  if (!SHA256.test(body.evidenceDigest ?? '') ||
      body.evidenceDigest !== digest(canonical(withoutEvidenceDigest(body)))) {
    errors.push('FRAME_SOURCE_EVIDENCE_DIGEST_INVALID');
  }
  if (typeof observation.signature !== 'string' ||
      !/^[A-Za-z0-9_-]+$/.test(observation.signature)) {
    errors.push('FRAME_SOURCE_SIGNATURE_INVALID');
  } else if (publicKey?.type === 'public' && publicKey.asymmetricKeyType === 'ed25519') {
    let verified = false;
    try {
      verified = verify(null, Buffer.from(canonical(body)), publicKey,
        Buffer.from(observation.signature, 'base64url'));
    } catch { verified = false; }
    if (!verified) errors.push('FRAME_SOURCE_SIGNATURE_INVALID');
  }
  return Object.freeze({
    valid: errors.length === 0,
    errors: Object.freeze(errors),
    evidenceDigest: body.evidenceDigest,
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
