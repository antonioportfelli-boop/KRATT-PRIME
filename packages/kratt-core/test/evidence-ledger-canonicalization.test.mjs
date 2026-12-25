import test from "node:test";
import assert from "node:assert/strict";
import { canonicalEvidenceJson, validateEvidenceEvent } from "../src/evidence-ledger.mjs";

function syntheticEd25519Signature() {
  const bytes = Buffer.alloc(64);
  // These three octets encode the base64url prefix "sk-". The value is a
  // deterministic public-signature fixture, not a credential or private key.
  bytes[0] = 178;
  bytes[1] = 79;
  bytes[2] = 128;
  return bytes.toString("base64url");
}

test("canonical evidence allows a correctly shaped Ed25519 signature field even when its bytes resemble a credential prefix", () => {
  const signature = syntheticEd25519Signature();
  assert.equal(signature.length, 86);
  assert.equal(signature.startsWith("sk-"), true);
  assert.doesNotThrow(() => canonicalEvidenceJson({
    metadata: { statement: { body: { eventId: "event-1" }, signature } },
  }));
});

test("credential-like values remain rejected outside the dedicated Ed25519 signature field", () => {
  const signature = syntheticEd25519Signature();
  assert.throws(() => canonicalEvidenceJson({
    metadata: { comment: signature },
  }), /SENSITIVE_VALUE/);
  assert.throws(() => canonicalEvidenceJson({
    metadata: { statement: { signature: "sk-this-is-not-an-ed25519-signature" } },
  }), /SENSITIVE_VALUE/);
});

test("validated evidence events retain signature-shaped public proof metadata", () => {
  const signature = syntheticEd25519Signature();
  const result = validateEvidenceEvent({
    schemaVersion: "kratt-evidence/v1",
    eventId: "event-1",
    eventType: "w03.verification",
    actorId: "toepaera",
    occurredAt: "2026-12-25T11:00:00.000Z",
    subject: "frame-9",
    decision: "OBSERVED",
    sourceRef: {
      provider: "github",
      resource: "github.com:1234",
      revision: "a".repeat(40),
    },
    artifactDigest: "sha256:" + "b".repeat(64),
    metadata: { statement: { body: { eventId: "event-1" }, signature } },
  });
  assert.equal(result.ok, true, result.reason);
});
