import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { OMEGA_AUTHORITY_SCHEMA, canonicalOmegaAuthorityPayload, createOmegaAuthority, isOmegaAuthority } from "../src/omega/phase2-authority.mjs";

const current = Date.parse("2026-12-09T12:00:00.000Z");
const iso = ms => new Date(current + ms).toISOString();
const fixture = Object.freeze({
  schema: OMEGA_AUTHORITY_SCHEMA, issuer: "issuer.local", keyId: "key-1", audience: "omega-local",
  taskId: "test-task", requestDigest: "sha256:" + "a".repeat(64),
  inputDigest: "sha256:" + "b".repeat(64), principalId: "goliath-test",
  capabilityId: "GENESIS.MATH.RATE.001", policyVersion: "policy-1",
  nonce: "unique-key-nonce0001", issuedAt: iso(-100), expiresAt: iso(1000)
});
const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const spare = generateKeyPairSync("ed25519");
const key = overrides => ({ issuer: fixture.issuer, keyId: fixture.keyId, publicKey,
  principals: [fixture.principalId], capabilities: [fixture.capabilityId], ...overrides });
const host = overrides => createOmegaAuthority({
  audience: fixture.audience, policyVersion: fixture.policyVersion, now: () => current,
  trustedKeys: [key()], ...overrides
});
const signed = (overrides = {}, signer = privateKey) => {
  const data = { ...fixture, ...overrides };
  return { ...data, signature: sign(null, canonicalOmegaAuthorityPayload(data), signer).toString("base64url") };
};
const bound = ({ taskId, requestDigest, inputDigest, principalId, capabilityId, policyVersion } = fixture) =>
  ({ taskId, requestDigest, inputDigest, principalId, capabilityId, policyVersion });

test("signed exact binding reaches real local policy evaluator and returns a stable immutable proof", () => {
  const credential = signed();
  const first = host().verify(credential, bound());
  const second = host({ now: () => current + 2 }).verify(credential, bound());
  assert.equal(first.status, "ALLOW");
  assert.equal(first.issuer, fixture.issuer);
  assert.equal(first.nonce, fixture.nonce);
  assert.equal(first.expiresAt, fixture.expiresAt);
  for (const field of ["credentialDigest", "nonceScope", "policyDecisionDigest"]) assert.match(first[field], /^sha256:[a-f0-9]{64}$/);
  assert(Object.isFrozen(first));
  assert.deepEqual(second, first);
});

test("deny default, request ALLOW fields, signature tampering and wrong signing key", () => {
  const authority = host();
  assert.equal(host({ trustedKeys: [] }).verify(signed(), bound()).reason, "UNTRUSTED_ISSUER_KEY");
  assert.equal(authority.verify({ ...signed(), ALLOW: true }, bound()).status, "DENY");
  assert.equal(authority.verify({ ...signed(), nonce: "attacker-bound-nonce1" }, bound()).reason, "INVALID_SIGNATURE");
  assert.equal(authority.verify(signed({}, spare.privateKey), bound()).reason, "INVALID_SIGNATURE");
  assert.equal(authority.verify({ ...signed(), signature: "A".repeat(85) + "B" }, bound()).reason, "INVALID_SIGNATURE");
  assert.equal(authority.verify({ ...signed(), signature: "+".repeat(86) }, bound()).reason, "INVALID_SIGNATURE");
});

test("reject substitution of any binding field, and eager or stale policy and audience", () => {
  const authority = host();
  const credential = signed();
  for (const field of Object.keys(bound())) {
    const value = field.endsWith("Digest") ? "sha256:" + "0".repeat(64) : "wrong-value";
    assert.equal(authority.verify(credential, { ...bound(), [field]: value }).reason, "AUTHORITY_BINDING_MISMATCH", field);
  }
  assert.equal(authority.verify(signed({ audience: "external-runtime" }), bound()).reason, "AUDIENCE_MISMATCH");
  assert.equal(host({ policyVersion: "policy-2" }).verify(credential, bound()).reason, "POLICY_VERSION_MISMATCH");
  assert.equal(authority.verify(signed({ issuedAt: iso(1) }), bound()).reason, "AUTHORITY_NOT_FRESH");
  assert.equal(authority.verify(signed({ expiresAt: iso(0) }), bound()).reason, "AUTHORITY_NOT_FRESH");
  assert.equal(host({ maxLifetimeMs: 1000 }).verify(credential, bound()).reason, "AUTHORITY_NOT_FRESH");
  assert.equal(host({ now: () => Number.NaN }).verify(credential, bound()).reason, "TRUSTED_CLOCK_REQUIRED");
});

test("issuer-scoped identity and capability lists cannot be extended after construction", () => {
  const trust = key();
  const authority = host({ trustedKeys: [trust] });
  const principalId = "untrusted-service";
  const capabilityId = "external.execution";
  trust.principals.push(principalId);
  trust.capabilities.push(capabilityId);
  assert.equal(authority.verify(signed({ principalId }), bound({ ...fixture, principalId })).reason, "AUTHORITY_SCOPE_DENIED");
  assert.equal(authority.verify(signed({ capabilityId }), bound({ ...fixture, capabilityId })).reason, "AUTHORITY_SCOPE_DENIED");
  assert.equal(authority.verify(signed({ issuer: "wrong-issuer" }), bound()).reason, "UNTRUSTED_ISSUER_KEY");
  assert.throws(() => host({ trustedKeys: [key(), key()] }), /KEY_DUPLICATE/);
  assert.throws(() => host({ trustedKeys: [key({ publicKey: privateKey })] }), /NOT_ED25519_PUBLIC/);
  const { publicKey: wrongKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  assert.throws(() => host({ trustedKeys: [key({ publicKey: wrongKey })] }), /NOT_ED25519_PUBLIC/);
  const pem = publicKey.export({ type: "spki", format: "pem" });
  assert.equal(host({ trustedKeys: [key({ publicKey: pem })] }).verify(signed(), bound()).status, "ALLOW");
});

test("rotation retains issuer nonce identity, while revocation and stop fail closed", () => {
  let stop = false;
  const authority = host({
    trustedKeys: [key(), key({ keyId: "key-2", publicKey: spare.publicKey })],
    isEmergencyStopped: () => stop,
    isRevoked: claims => { assert(Object.isFrozen(claims)); return claims.keyId === "key-1"; }
  });
  const old = signed();
  const rotated = signed({ keyId: "key-2" }, spare.privateKey);
  assert.equal(authority.verify(old, bound()).reason, "AUTHORITY_REVOKED");
  assert.equal(authority.verify(rotated, bound()).nonceScope, host().verify(old, bound()).nonceScope);
  assert.equal(authority.verify(rotated, bound()).status, "ALLOW");
  stop = true;
  assert.equal(authority.verify(rotated, bound()).reason, "EMERGENCY_STOP");
  assert.equal(host({ isEmergencyStopped: () => Promise.resolve(false) }).verify(old, bound()).status, "DENY");
  assert.equal(host({ isRevoked: () => { throw new Error("unavailable"); } }).verify(old, bound()).status, "DENY");
});

test("do not read getters or proxies; canonical grant denies extra fields and non-UTC input", () => {
  let getterReads = 0;
  const accessor = { ...signed() };
  Object.defineProperty(accessor, "nonce", { enumerable: true, get() { getterReads++; return fixture.nonce; } });
  const authority = host();
  assert.equal(authority.verify(accessor, bound()).status, "DENY");
  const proxy = new Proxy(signed(), { getPrototypeOf() { getterReads++; return Object.prototype; } });
  assert.equal(authority.verify(proxy, bound()).status, "DENY");
  assert.equal(getterReads, 0);
  assert.throws(() => canonicalOmegaAuthorityPayload({ ...fixture, issuer: fixture.issuer + "\n" }), /GRANT_INVALID/);
  assert.throws(() => canonicalOmegaAuthorityPayload({ ...fixture, issuedAt: "2026-02-30T12:00:00.000Z" }), /TIME_INVALID/);
  assert.throws(() => canonicalOmegaAuthorityPayload({ ...fixture, nonce: "x".repeat(129) }), /GRANT_INVALID/);
  assert.throws(() => canonicalOmegaAuthorityPayload({ ...fixture, claims: "ALLOW" }), /RECORD_INVALID/);
});

test("brand genuine authority hosts and require every DAG node capability from the signed key scope", () => {
  const vertexCapability = "GENESIS.NODE.EXAMPLE.001";
  const spareCapability = "GENESIS.NODE.EXAMPLE.002";
  const authority = host({ trustedKeys: [key({ capabilities: [fixture.capabilityId, vertexCapability, spareCapability] })] });
  assert.equal(isOmegaAuthority(authority), true);
  assert.equal(isOmegaAuthority({ verify: authority.verify }), false);
  assert.equal(isOmegaAuthority(new Proxy(authority, {})), false);
  const grant = signed();
  const required = { requiredCapabilities: [vertexCapability, spareCapability] };
  const matching = authority.verify(grant, bound(), required);
  assert.equal(matching.status, "ALLOW");
  assert.notEqual(matching.policyDecisionDigest, authority.verify(grant, bound()).policyDecisionDigest);
  assert.equal(matching.policyDecisionDigest, authority.verify(grant, bound(), {
    requiredCapabilities: [spareCapability, vertexCapability]
  }).policyDecisionDigest);
  assert.equal(host().verify(grant, bound(), required).reason, "AUTHORITY_SCOPE_DENIED");
  assert.equal(authority.verify(grant, bound(), { requiredCapabilities: [vertexCapability, vertexCapability] }).reason,
    "INVALID_REQUIRED_CAPABILITIES");
  assert.equal(authority.verify(grant, bound(), { requiredCapabilities: [vertexCapability], allow: true }).status, "DENY");
});
