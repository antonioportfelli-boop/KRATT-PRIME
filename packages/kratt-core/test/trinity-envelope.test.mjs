import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { digestCanonicalRequest } from "../src/canonical-request.mjs";
import {
  createTrinityEnvelope,
  verifyTrinityEnvelope,
  admitTrinityEnvelope,
  TUIP_PROTOCOL_VERSION,
  TRINITY_ENVELOPE_SCHEMA,
} from "../src/trinity-envelope.mjs";

const keys = generateKeyPairSync("ed25519");
const now = Date.parse("2026-12-11T12:00:00.000Z");
const pins = Object.freeze({
  keyId: "test-key",
  sourceSystem: "KRATT-PRIME",
  targetSystem: "GOLIATH-OS",
  tenantId: "tenant-a",
  principalId: "architect",
  capabilityId: "math.divide",
  capabilityVersion: "1.0.0",
  sourceCommitSha: "3ee939d02b5f588d06d07ea4590699f286a50da8",
});

function makeEnvelope(overrides = {}) {
  const payload = { numerator: 84, denominator: 2 };
  return createTrinityEnvelope({
    protocolVersion: TUIP_PROTOCOL_VERSION,
    schemaVersion: TRINITY_ENVELOPE_SCHEMA,
    messageId: "message-001",
    correlationId: "correlation-001",
    idempotencyKey: "idempotency-001",
    sourceSystem: pins.sourceSystem,
    targetSystem: pins.targetSystem,
    tenantId: pins.tenantId,
    principalId: pins.principalId,
    capabilityId: pins.capabilityId,
    capabilityVersion: pins.capabilityVersion,
    messageType: "request",
    sourceCommitSha: pins.sourceCommitSha,
    createdAt: "2026-12-11T11:59:00.000Z",
    expiresAt: "2026-12-11T12:04:00.000Z",
    traceId: "trace-001",
    authorizationRef: "grant-001",
    resourceReservationRef: "reservation-001",
    evidenceRefs: ["evidence-001"],
    payloadDigest: digestCanonicalRequest(payload).digest,
    payload,
    ...overrides,
  }, {
    privateKey: keys.privateKey,
    keyId: pins.keyId,
  });
}

function verifyOptions(extra = {}) {
  return {
    publicKey: keys.publicKey,
    expected: pins,
    now,
    ...extra,
  };
}

test("signs and verifies a canonical TUIP/1 envelope", () => {
  const envelope = makeEnvelope();
  const verified = verifyTrinityEnvelope(envelope, verifyOptions());
  assert.equal(Object.isFrozen(envelope), true);
  assert.equal(Object.isFrozen(envelope.payload), true);
  assert.equal(verified.status, "VERIFIED_SIGNATURE");
  assert.equal(verified.signatureVerified, true);
});

test("signature verification does not confer execution authority", () => {
  const verified = verifyTrinityEnvelope(makeEnvelope(), verifyOptions());
  assert.equal(verified.authorized, false);
});

test("blocks admission when trusted policy and replay dependencies are absent", async () => {
  const result = await admitTrinityEnvelope(makeEnvelope(), verifyOptions());
  assert.equal(result.status, "BLOCKED");
  assert.equal(result.authorized, false);
});

test("admits only after a matching policy decision and replay claim", async () => {
  const result = await admitTrinityEnvelope(makeEnvelope(), verifyOptions({
    authorize: async () => ({
      allowed: true,
      authorizationRef: "grant-001",
    }),
    replayGuard: {
      claim: async () => ({ claimed: true }),
    },
  }));
  assert.equal(result.status, "ADMITTED");
  assert.equal(result.dispatchAllowed, true);
});

test("rejects payload tampering and cross-tenant pin substitution", () => {
  const envelope = makeEnvelope();
  const changedPayload = verifyTrinityEnvelope({
    ...envelope,
    payload: { numerator: 84, denominator: 3 },
  }, verifyOptions());
  const changedTenant = verifyTrinityEnvelope(envelope, verifyOptions({
    expected: { ...pins, tenantId: "tenant-b" },
  }));
  assert.equal(changedPayload.status, "DENIED");
  assert.equal(changedTenant.status, "DENIED");
});

test("rejects expired, future-dated, and non-UTC timestamps", () => {
  const expired = verifyTrinityEnvelope(makeEnvelope({
    createdAt: "2026-12-11T11:00:00.000Z",
    expiresAt: "2026-12-11T11:59:00.000Z",
  }), verifyOptions());
  const future = verifyTrinityEnvelope(makeEnvelope({
    createdAt: "2026-12-11T12:01:00.000Z",
  }), verifyOptions());
  const unsignedOffset = makeEnvelope();
  const offsetTime = verifyTrinityEnvelope({
    ...unsignedOffset,
    createdAt: "2026-12-11T11:59:00+02:00",
  }, verifyOptions());
  assert.equal(expired.reason, "TUIP_EXPIRED");
  assert.equal(future.reason, "TUIP_NOT_YET_VALID");
  assert.equal(offsetTime.reason, "TUIP_TIME_WINDOW_INVALID");
});

test("denies mismatched authorization references and duplicate replay claims", async () => {
  const wrongGrant = await admitTrinityEnvelope(makeEnvelope(), verifyOptions({
    authorize: async () => ({
      allowed: true,
      authorizationRef: "other-grant",
    }),
    replayGuard: { claim: async () => ({ claimed: true }) },
  }));
  const duplicate = await admitTrinityEnvelope(makeEnvelope(), verifyOptions({
    authorize: async () => ({
      allowed: true,
      authorizationRef: "grant-001",
    }),
    replayGuard: { claim: async () => ({ claimed: false }) },
  }));
  assert.equal(wrongGrant.reason, "TUIP_AUTHORIZATION_DENIED");
  assert.equal(duplicate.reason, "TUIP_REPLAY_DETECTED");
});

test("fails closed when the durable replay ledger is unavailable", async () => {
  const result = await admitTrinityEnvelope(makeEnvelope(), verifyOptions({
    authorize: async () => ({
      allowed: true,
      authorizationRef: "grant-001",
    }),
    replayGuard: {
      claim: async () => { throw new Error("store unavailable"); },
    },
  }));
  assert.equal(result.status, "BLOCKED");
  assert.equal(result.reason, "TUIP_REPLAY_LEDGER_UNAVAILABLE");
});
