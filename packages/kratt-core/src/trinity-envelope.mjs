import { KeyObject, sign, verify } from "node:crypto";
import { types } from "node:util";
import {
  canonicalizeRequest,
  digestCanonicalRequest,
} from "./canonical-request.mjs";

export const TUIP_PROTOCOL_VERSION = "TUIP/1";
export const TRINITY_ENVELOPE_SCHEMA = "3xt-trinity-envelope/v1";
export const TRINITY_MESSAGE_TYPES = Object.freeze([
  "request", "response", "event", "receipt", "proposal", "health", "control",
]);

const REQUIRED = [
  "protocolVersion", "schemaVersion", "messageId", "correlationId",
  "idempotencyKey", "sourceSystem", "targetSystem", "tenantId",
  "principalId", "capabilityId", "capabilityVersion", "messageType",
  "sourceCommitSha", "createdAt", "expiresAt", "traceId", "evidenceRefs",
  "payloadDigest", "payload", "signature",
];
const UNSIGNED_REQUIRED = REQUIRED.filter((field) => field !== "signature");
const OPTIONAL = ["causationId", "authorizationRef", "resourceReservationRef"];
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,191}$/;
const SHA1 = /^[a-f0-9]{40}$/;
const SHA256 = /^sha256:[a-f0-9]{64}$/;
const UTC_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;

const fail = (code) => { throw new TypeError(code); };
const validId = (value) => typeof value === "string" && ID.test(value);

function snapshot(value, maxBytes = 65_536) {
  return JSON.parse(canonicalizeRequest(value, { maxBytes }).text);
}

function freezeDeep(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) freezeDeep(child);
    Object.freeze(value);
  }
  return value;
}

function exactObject(value, required, optional = []) {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    types.isProxy(value) ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(value))
  ) fail("TUIP_OBJECT_INVALID");

  const keys = Reflect.ownKeys(value);
  if (
    keys.some((key) =>
      typeof key !== "string" ||
      (!required.includes(key) && !optional.includes(key))
    ) ||
    required.some((key) => !Object.hasOwn(value, key))
  ) fail("TUIP_FIELDS_INVALID");

  for (const key of keys) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor?.enumerable || !Object.hasOwn(descriptor, "value")) {
      fail("TUIP_ACCESSOR_OR_HIDDEN_FIELD");
    }
  }
}

function validateUnsigned(envelope) {
  exactObject(envelope, UNSIGNED_REQUIRED, OPTIONAL);

  if (
    envelope.protocolVersion !== TUIP_PROTOCOL_VERSION ||
    envelope.schemaVersion !== TRINITY_ENVELOPE_SCHEMA
  ) fail("TUIP_VERSION_UNSUPPORTED");

  for (const field of [
    "messageId", "correlationId", "idempotencyKey", "sourceSystem",
    "targetSystem", "tenantId", "principalId", "capabilityId",
    "capabilityVersion", "traceId",
  ]) {
    if (!validId(envelope[field])) fail("TUIP_IDENTIFIER_INVALID");
  }

  for (const field of OPTIONAL) {
    if (Object.hasOwn(envelope, field) && !validId(envelope[field])) {
      fail("TUIP_REFERENCE_INVALID");
    }
  }

  if (!TRINITY_MESSAGE_TYPES.includes(envelope.messageType)) {
    fail("TUIP_MESSAGE_TYPE_INVALID");
  }
  if (!SHA1.test(envelope.sourceCommitSha)) fail("TUIP_SOURCE_COMMIT_INVALID");

  const createdAt = Date.parse(envelope.createdAt);
  const expiresAt = Date.parse(envelope.expiresAt);
  if (
    !UTC_TIMESTAMP.test(envelope.createdAt) ||
    !UTC_TIMESTAMP.test(envelope.expiresAt) ||
    !Number.isFinite(createdAt) ||
    !Number.isFinite(expiresAt) ||
    expiresAt <= createdAt
  ) fail("TUIP_TIME_WINDOW_INVALID");

  if (
    !Array.isArray(envelope.evidenceRefs) ||
    envelope.evidenceRefs.length > 32 ||
    envelope.evidenceRefs.some((reference) => !validId(reference)) ||
    new Set(envelope.evidenceRefs).size !== envelope.evidenceRefs.length
  ) fail("TUIP_EVIDENCE_REFS_INVALID");

  let payloadDigest;
  try {
    payloadDigest = digestCanonicalRequest(envelope.payload, {
      maxBytes: 32_768,
    }).digest;
  } catch {
    fail("TUIP_PAYLOAD_INVALID");
  }
  if (!SHA256.test(envelope.payloadDigest) ||
      envelope.payloadDigest !== payloadDigest) {
    fail("TUIP_PAYLOAD_DIGEST_MISMATCH");
  }
}

function validateKey(key, type) {
  if (
    types.isProxy(key) ||
    !(key instanceof KeyObject) ||
    key.type !== type ||
    key.asymmetricKeyType !== "ed25519"
  ) fail("TUIP_KEY_INVALID");
  return key;
}

function signingBody(envelope) {
  return {
    ...envelope,
    signature: {
      algorithm: envelope.signature.algorithm,
      keyId: envelope.signature.keyId,
    },
  };
}

function signingBytes(envelope) {
  return Buffer.from(
    canonicalizeRequest(envelope, { maxBytes: 65_536 }).text,
    "utf8",
  );
}

function denied(reason) {
  return Object.freeze({
    status: "DENIED",
    reason,
    signatureVerified: false,
    authorized: false,
  });
}

/**
 * Build a signed data envelope using a host-provisioned Ed25519 private key.
 * This module never generates, exports, stores, or rotates keys.
 */
export function createTrinityEnvelope(input, { privateKey, keyId } = {}) {
  validateKey(privateKey, "private");
  if (!validId(keyId)) fail("TUIP_KEY_ID_INVALID");

  const unsigned = snapshot(input);
  if (Object.hasOwn(unsigned, "signature")) fail("TUIP_ALREADY_SIGNED");
  validateUnsigned(unsigned);

  const signable = {
    ...unsigned,
    signature: { algorithm: "Ed25519", keyId },
  };
  const signed = {
    ...signable,
    signature: {
      ...signable.signature,
      value: sign(null, signingBytes(signable), privateKey).toString("base64url"),
    },
  };
  return freezeDeep(snapshot(signed));
}

/**
 * Verify integrity and host-configured identity pins.
 * A valid signature is not authorization and never enables execution.
 */
export function verifyTrinityEnvelope(input, {
  publicKey,
  expected,
  now = Date.now(),
  maxLifetimeMs = 900_000,
  clockSkewMs = 30_000,
} = {}) {
  try {
    validateKey(publicKey, "public");
    const envelope = snapshot(input);
    exactObject(envelope, REQUIRED, OPTIONAL);
    exactObject(envelope.signature, ["algorithm", "keyId", "value"]);

    const unsigned = { ...envelope };
    delete unsigned.signature;
    validateUnsigned(unsigned);

    if (
      envelope.signature.algorithm !== "Ed25519" ||
      !validId(envelope.signature.keyId) ||
      !/^[A-Za-z0-9_-]{86}$/.test(envelope.signature.value)
    ) fail("TUIP_SIGNATURE_SHAPE_INVALID");

    exactObject(expected, [
      "keyId", "sourceSystem", "targetSystem", "tenantId",
      "principalId", "capabilityId", "capabilityVersion",
    ], ["sourceCommitSha"]);

    for (const [field, pin] of Object.entries(expected)) {
      if (field === "keyId") {
        if (!validId(pin) || envelope.signature.keyId !== pin) {
          fail("TUIP_KEY_PIN_MISMATCH");
        }
      } else if (field === "sourceCommitSha") {
        if (!SHA1.test(pin) || envelope.sourceCommitSha !== pin) {
          fail("TUIP_SOURCE_PIN_MISMATCH");
        }
      } else if (!validId(pin) || envelope[field] !== pin) {
        fail("TUIP_SCOPE_PIN_MISMATCH");
      }
    }

    if (
      !Number.isSafeInteger(now) ||
      !Number.isSafeInteger(maxLifetimeMs) ||
      maxLifetimeMs < 1 ||
      maxLifetimeMs > 86_400_000 ||
      !Number.isSafeInteger(clockSkewMs) ||
      clockSkewMs < 0 ||
      clockSkewMs > 300_000
    ) fail("TUIP_CLOCK_POLICY_INVALID");

    const createdAt = Date.parse(envelope.createdAt);
    const expiresAt = Date.parse(envelope.expiresAt);
    if (createdAt > now + clockSkewMs) fail("TUIP_NOT_YET_VALID");
    if (expiresAt <= now) fail("TUIP_EXPIRED");
    if (expiresAt - createdAt > maxLifetimeMs) fail("TUIP_LIFETIME_EXCEEDED");

    const signature = Buffer.from(envelope.signature.value, "base64url");
    if (
      signature.length !== 64 ||
      signature.toString("base64url") !== envelope.signature.value ||
      !verify(
        null,
        signingBytes(signingBody(envelope)),
        publicKey,
        signature,
      )
    ) fail("TUIP_SIGNATURE_INVALID");

    const immutable = freezeDeep(envelope);
    return Object.freeze({
      status: "VERIFIED_SIGNATURE",
      signatureVerified: true,
      authorized: false,
      envelope: immutable,
      envelopeDigest: digestCanonicalRequest(signingBody(immutable)).digest,
    });
  } catch (error) {
    const reason = typeof error?.message === "string" &&
      error.message.startsWith("TUIP_")
      ? error.message
      : "TUIP_VERIFICATION_FAILED";
    return denied(reason);
  }
}

/**
 * Default-deny admission gate. The host must provide:
 * - an independent request-bound authorization decision (e.g. CERBERUS);
 * - an atomic, durable replay/idempotency claim.
 * This function admits but does not dispatch or perform side effects.
 */
export async function admitTrinityEnvelope(input, options = {}) {
  const verified = verifyTrinityEnvelope(input, options);
  if (verified.status !== "VERIFIED_SIGNATURE") return verified;

  if (
    typeof options.authorize !== "function" ||
    typeof options.replayGuard?.claim !== "function"
  ) {
    return Object.freeze({
      status: "BLOCKED",
      reason: "TUIP_ADMISSION_DEPENDENCIES_REQUIRED",
      signatureVerified: true,
      authorized: false,
    });
  }

  const envelope = verified.envelope;
  if (!envelope.authorizationRef) {
    return Object.freeze({
      status: "DENIED",
      reason: "TUIP_AUTHORIZATION_REF_REQUIRED",
      signatureVerified: true,
      authorized: false,
    });
  }

  let decision;
  try {
    decision = await options.authorize(envelope);
  } catch {
    return Object.freeze({
      status: "DENIED",
      reason: "TUIP_AUTHORIZER_FAILED",
      signatureVerified: true,
      authorized: false,
    });
  }

  if (
    decision?.allowed !== true ||
    decision.authorizationRef !== envelope.authorizationRef
  ) {
    return Object.freeze({
      status: "DENIED",
      reason: "TUIP_AUTHORIZATION_DENIED",
      signatureVerified: true,
      authorized: false,
    });
  }

  let claim;
  try {
    claim = await options.replayGuard.claim({
      messageId: envelope.messageId,
      idempotencyKey: envelope.idempotencyKey,
      envelopeDigest: verified.envelopeDigest,
      tenantId: envelope.tenantId,
      principalId: envelope.principalId,
      expiresAt: envelope.expiresAt,
    });
  } catch {
    return Object.freeze({
      status: "BLOCKED",
      reason: "TUIP_REPLAY_LEDGER_UNAVAILABLE",
      signatureVerified: true,
      authorized: false,
    });
  }

  if (claim?.claimed !== true) {
    return Object.freeze({
      status: "DENIED",
      reason: "TUIP_REPLAY_DETECTED",
      signatureVerified: true,
      authorized: false,
    });
  }

  return Object.freeze({
    status: "ADMITTED",
    signatureVerified: true,
    authorized: true,
    dispatchAllowed: true,
    authorizationRef: envelope.authorizationRef,
    messageId: envelope.messageId,
    idempotencyKey: envelope.idempotencyKey,
    envelopeDigest: verified.envelopeDigest,
    envelope,
  });
}
