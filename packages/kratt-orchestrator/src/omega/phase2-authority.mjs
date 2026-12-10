/**
 * Offline OMEGA admission: a signed, scoped service grant followed by the
 * repository policy evaluator. No transport, trust discovery or key creation.
 * A verified grant is not a consumed grant: its caller must fence nonceScope
 * atomically with durable task admission, scoped to the same journal/account.
 */
import { createPublicKey, KeyObject, verify as verifySignature } from "node:crypto";
import { types } from "node:util";
import { canonicalizeRequest, digestCanonicalRequest } from "../../../kratt-core/src/canonical-request.mjs";
import { KRATT_SCHEMA_VERSION } from "../../../kratt-core/src/contracts.mjs";
import { evaluatePolicy } from "../../../kratt-core/src/policy.mjs";

export const OMEGA_AUTHORITY_SCHEMA = "3xt-omega-authority/v1";
const DOMAIN = "3xt:omega:authority:grant:v1\0";
const ACTION = "omega-local-compute";
const TARGET_TYPE = "omega-local-capability";
const AUTHORITY = "omega-local-signed-grant";
const MAX_BYTES = 2048;
const AUTHORITIES = new WeakMap();
const LIFETIME_LIMIT = 300_000;
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,191}$/;
const DIGEST = /^sha256:[0-9a-f]{64}$/;
const NONCE = /^[A-Za-z0-9_-]{16,128}$/;
const SIGNATURE = /^[A-Za-z0-9_-]{86}$/;
const TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const BINDING_FIELDS = Object.freeze(["taskId", "requestDigest", "inputDigest", "principalId", "capabilityId", "policyVersion"]);
const GRANT_FIELDS = Object.freeze(["schema", "issuer", "keyId", "audience", ...BINDING_FIELDS, "nonce", "issuedAt", "expiresAt"]);
const KEY_FIELDS = Object.freeze(["issuer", "keyId", "publicKey", "principals", "capabilities"]);
const matches = (value, pattern) => typeof value === "string" && pattern.exec(value)?.[0] === value;
const isId = value => matches(value, ID);
const deny = reason => Object.freeze({ status: "DENY", reason });
const hash = (value, maxBytes = 4096) => digestCanonicalRequest(value, { maxBytes }).digest;

function exactRecord(value, keys) {
  if (value === null || typeof value !== "object" || types.isProxy(value) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(value)) ||
      Reflect.ownKeys(value).length !== keys.length) throw new TypeError("OMEGA_AUTHORITY_RECORD_INVALID");
  const result = Object.create(null);
  for (const name of keys) {
    const descriptor = Object.getOwnPropertyDescriptor(value, name);
    if (!descriptor?.enumerable || !Object.hasOwn(descriptor, "value")) throw new TypeError("OMEGA_AUTHORITY_FIELD_INVALID");
    result[name] = descriptor.value;
  }
  return Object.freeze(result);
}

function boundedList(value, limit) {
  if (types.isProxy(value) || !Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype ||
      value.length > limit || Reflect.ownKeys(value).length !== value.length + 1)
    throw new TypeError("OMEGA_AUTHORITY_LIST_INVALID");
  return Array.from({ length: value.length }, (_, i) => {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(i));
    if (!descriptor?.enumerable || !Object.hasOwn(descriptor, "value")) throw new TypeError("OMEGA_AUTHORITY_LIST_INVALID");
    return descriptor.value;
  });
}

function time(value) {
  if (!matches(value, TIME)) throw new TypeError("OMEGA_AUTHORITY_TIME_INVALID");
  const ms = Date.parse(value);
  if (!Number.isSafeInteger(ms) || ms < 0 || new Date(ms).toISOString() !== value)
    throw new TypeError("OMEGA_AUTHORITY_TIME_INVALID");
  return ms;
}

function validateBinding(value) {
  for (const name of BINDING_FIELDS) {
    const pattern = name.endsWith("Digest") ? DIGEST : ID;
    if (!matches(value[name], pattern)) throw new TypeError("OMEGA_AUTHORITY_BINDING_INVALID");
  }
}

function unsignedGrant(grant) {
  validateBinding(grant);
  if (grant.schema !== OMEGA_AUTHORITY_SCHEMA || ![grant.issuer, grant.keyId, grant.audience].every(isId) ||
      !matches(grant.nonce, NONCE)) throw new TypeError("OMEGA_AUTHORITY_GRANT_INVALID");
  time(grant.issuedAt);
  time(grant.expiresAt);
  return Buffer.from(DOMAIN + canonicalizeRequest(grant, { maxBytes: MAX_BYTES }).text, "utf8");
}

/** Issuer-side canonical bytes; signature encoding is base64url without padding. */
export function canonicalOmegaAuthorityPayload(unsigned) {
  return unsignedGrant(exactRecord(unsigned, GRANT_FIELDS));
}

function keyIndex(trustedKeys) {
  const keys = new Map();
  for (const raw of boundedList(trustedKeys, 64)) {
    const { issuer, keyId, publicKey, principals, capabilities } = exactRecord(raw, KEY_FIELDS);
    if (!isId(issuer) || !isId(keyId)) throw new TypeError("OMEGA_AUTHORITY_KEY_INVALID");
    const index = JSON.stringify([issuer, keyId]);
    if (keys.has(index)) throw new TypeError("OMEGA_AUTHORITY_KEY_DUPLICATE");
    let key = publicKey;
    if (typeof key === "string" && key.length <= 2048 && key.startsWith("-----BEGIN PUBLIC KEY-----"))
      key = createPublicKey(key);
    if (types.isProxy(key) || !(key instanceof KeyObject) || key.type !== "public" || key.asymmetricKeyType !== "ed25519")
      throw new TypeError("OMEGA_AUTHORITY_KEY_NOT_ED25519_PUBLIC");
    const scope = values => {
      const ids = boundedList(values, 64);
      if (!ids.length || !ids.every(isId) || new Set(ids).size !== ids.length)
        throw new TypeError("OMEGA_AUTHORITY_SCOPE_INVALID");
      return new Set(ids);
    };
    keys.set(index, { key, principals: scope(principals), capabilities: scope(capabilities) });
  }
  return keys;
}

function localPolicy(grant, current) {
  const target = { resource_type: TARGET_TYPE, resource_id: grant.capabilityId };
  const task = {
    schema_version: KRATT_SCHEMA_VERSION, task_id: grant.taskId, actor: grant.principalId,
    action: ACTION, target, constraints: {}, required_evidence: [], created_at: grant.issuedAt,
    requested_authority: [], status: "PENDING"
  };
  const context = {
    schema_version: KRATT_SCHEMA_VERSION, authorities: [AUTHORITY], allowed_targets: [target],
    policies: [{ action: ACTION, required_authority: AUTHORITY, target_types: [TARGET_TYPE], side_effect_class: "READ_ONLY" }],
    evaluated_at: grant.issuedAt, expires_at: grant.expiresAt, kill_switch: false
  };
  // READ_ONLY class is for the pure computation. Runtime's local ledger writes
  // are internal bookkeeping, never dispatched via this policy as a user action.
  return evaluatePolicy(task, [], context, { now: current });
}

export function isOmegaAuthority(value) { return AUTHORITIES.has(value); }
export function isOmegaAuthorityFor(value,audience) { return AUTHORITIES.has(value) && AUTHORITIES.get(value)===audience; }

/**
 * Trusted configuration must come from the host, never a request. For a
 * composite capability, the verified caller must derive requiredCapabilities
 * from the immutable request whose digest is in the binding. Rotation:
 * configure a new key ID and retire/revoke the old one. Revocation callback
 * receives verified immutable claims and must return false to allow. A grant
 * cannot authorize network dispatch, host commands or paid providers.
 */
export function createOmegaAuthority({
  audience, policyVersion, trustedKeys = [], now = Date.now, maxLifetimeMs = LIFETIME_LIMIT,
  isRevoked = () => false, isEmergencyStopped = () => false
} = {}) {
  if (!isId(audience) || !isId(policyVersion) ||
      !Number.isSafeInteger(maxLifetimeMs) || maxLifetimeMs < 1 || maxLifetimeMs > LIFETIME_LIMIT ||
      [now, isRevoked, isEmergencyStopped].some(check => typeof check !== "function"))
    throw new TypeError("OMEGA_AUTHORITY_CONFIG_INVALID");
  const keys = keyIndex(trustedKeys);
  const authority = Object.freeze({
    verify(input, request, required = { requiredCapabilities: [] }) {
      try {
        const binding = exactRecord(request, BINDING_FIELDS);
        validateBinding(binding);
        const capabilities = boundedList(exactRecord(required, ["requiredCapabilities"]).requiredCapabilities, 64);
        if (!capabilities.every(isId) || new Set(capabilities).size !== capabilities.length)
          return deny("INVALID_REQUIRED_CAPABILITIES");
        capabilities.sort();
        const { signature, ...grant } = exactRecord(input, [...GRANT_FIELDS, "signature"]);
        const bytes = unsignedGrant(grant);
        if (!matches(signature, SIGNATURE)) return deny("INVALID_SIGNATURE");
        const decoded = Buffer.from(signature, "base64url");
        if (decoded.length !== 64 || decoded.toString("base64url") !== signature) return deny("INVALID_SIGNATURE");
        if (grant.audience !== audience) return deny("AUDIENCE_MISMATCH");
        if (grant.policyVersion !== policyVersion) return deny("POLICY_VERSION_MISMATCH");
        if (BINDING_FIELDS.some(field => binding[field] !== grant[field])) return deny("AUTHORITY_BINDING_MISMATCH");
        const trusted = keys.get(JSON.stringify([grant.issuer, grant.keyId]));
        if (!trusted) return deny("UNTRUSTED_ISSUER_KEY");
        if (!trusted.principals.has(grant.principalId) || !trusted.capabilities.has(grant.capabilityId) ||
            capabilities.some(id => !trusted.capabilities.has(id)))
          return deny("AUTHORITY_SCOPE_DENIED");
        const current = now();
        const issued = time(grant.issuedAt), expires = time(grant.expiresAt);
        if (!Number.isSafeInteger(current) || current < 0) return deny("TRUSTED_CLOCK_REQUIRED");
        if (issued > current || expires <= current || expires <= issued || expires - issued > maxLifetimeMs)
          return deny("AUTHORITY_NOT_FRESH");
        if (!verifySignature(null, bytes, trusted.key, decoded)) return deny("INVALID_SIGNATURE");
        const credentialDigest = hash({ ...grant, signature });
        const signedClaims = Object.freeze({ ...grant, credentialDigest });
        if (isEmergencyStopped() !== false) return deny("EMERGENCY_STOP");
        if (isRevoked(signedClaims) !== false) return deny("AUTHORITY_REVOKED");
        const policy = localPolicy(grant, current);
        if (policy.decision !== "ALLOW") return deny("LOCAL_POLICY_DENIED");
        return Object.freeze({
          status: "ALLOW", credentialDigest, issuer: grant.issuer, keyId: grant.keyId,
          nonce: grant.nonce, expiresAt: grant.expiresAt,
          nonceScope: hash({ schema: "3xt-omega-nonce/v1", issuer: grant.issuer, nonce: grant.nonce }),
          policyDecisionDigest: hash({ schema: "3xt-omega-local-policy-decision/v1", binding, policy, credentialDigest, requiredCapabilitiesDigest: hash(capabilities, 16384) })
        });
      } catch {
        return deny("AUTHORITY_UNVERIFIABLE");
      }
    }
  });
  AUTHORITIES.set(authority,audience);
  return authority;
}
