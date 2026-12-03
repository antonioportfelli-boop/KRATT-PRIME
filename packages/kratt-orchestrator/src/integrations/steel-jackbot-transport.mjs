import { createHash, createHmac, timingSafeEqual } from "node:crypto";

const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,191}$/;
const DIGEST = /^sha256:[a-f0-9]{64}$/;
const HEX = /^[a-f0-9]{64}$/;
const EVENT_TYPES = new Set([
  "scm.branch.updated",
  "scm.pull_request.updated",
  "scm.workflow_run.completed",
  "scm.merge_request.updated",
]);

function plain(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function exact(value, keys) {
  if (!plain(value)) return false;
  const actual = Reflect.ownKeys(value);
  if (actual.length !== keys.length || actual.some(key => typeof key !== "string" || !keys.includes(key))) return false;
  return keys.every(key => {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    return descriptor && Object.hasOwn(descriptor, "value") && descriptor.enumerable;
  });
}

function canonical(value) {
  if (value === null || typeof value === "string" || typeof value === "boolean") return JSON.stringify(value);
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new TypeError("STEEL_JACKBOT_JSON_NUMBER_INVALID");
    return JSON.stringify(Object.is(value, -0) ? 0 : value);
  }
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
  if (!plain(value)) throw new TypeError("STEEL_JACKBOT_JSON_SHAPE_INVALID");
  const keys = Object.keys(value).sort();
  return "{" + keys.map(key => JSON.stringify(key) + ":" + canonical(value[key])).join(",") + "}";
}

function sha256(value) {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function hmac(secret, value) {
  return createHmac("sha256", secret).update(value, "utf8").digest("hex");
}

function safeEqualHex(left, right) {
  if (typeof left !== "string" || typeof right !== "string" || !HEX.test(left) || !HEX.test(right)) return false;
  return timingSafeEqual(Buffer.from(left, "hex"), Buffer.from(right, "hex"));
}

function isoNow(now) {
  const value = now();
  const millis = value instanceof Date ? value.getTime()
    : typeof value === "number" ? value : Date.parse(value);
  if (!Number.isFinite(millis)) throw new TypeError("STEEL_JACKBOT_CLOCK_INVALID");
  return new Date(millis).toISOString();
}

function validEnvelope(message) {
  if (!exact(message, ["schemaVersion", "idempotencyKey", "bindingId", "connectionId", "sourceRef", "event"]) ||
      message.schemaVersion !== "kratt-jackbot-event/v1" ||
      typeof message.bindingId !== "string" || !ID.test(message.bindingId) ||
      typeof message.connectionId !== "string" || !ID.test(message.connectionId) ||
      typeof message.sourceRef !== "string" || !/^(github|gitlab):[A-Za-z0-9_.:/-]{1,255}$/.test(message.sourceRef) ||
      !exact(message.event, ["eventId", "eventType", "correlationId", "occurredAt", "payloadDigest", "evidenceRef"]) ||
      typeof message.event.eventId !== "string" || !ID.test(message.event.eventId) ||
      typeof message.event.eventType !== "string" || !EVENT_TYPES.has(message.event.eventType) ||
      typeof message.event.correlationId !== "string" || !ID.test(message.event.correlationId) ||
      typeof message.event.occurredAt !== "string" || !Number.isFinite(Date.parse(message.event.occurredAt)) ||
      typeof message.event.payloadDigest !== "string" || !DIGEST.test(message.event.payloadDigest) ||
      typeof message.event.evidenceRef !== "string" || !ID.test(message.event.evidenceRef)) return false;
  return message.idempotencyKey === "jackbot:" + message.bindingId + ":" + message.event.eventId;
}

function parseEndpoint(endpoint, allowInsecureLoopback) {
  let url;
  try { url = new URL(endpoint); } catch { throw new TypeError("STEEL_JACKBOT_ENDPOINT_INVALID"); }
  const loopback = ["127.0.0.1", "::1", "localhost"].includes(url.hostname);
  if ((url.protocol !== "https:" && !(allowInsecureLoopback && loopback && url.protocol === "http:")) ||
      url.username || url.password || url.search || url.hash ||
      url.pathname !== "/api/kratt/jackbot") {
    throw new TypeError("STEEL_JACKBOT_ENDPOINT_POLICY_DENIED");
  }
  return url;
}

/**
 * Authenticated STEEL delivery transport and portable receiver.
 *
 * HMAC authenticates the exact request body and the STEEL ACK receipt. Provider
 * payloads are never transmitted: only normalized event metadata, its digest,
 * and the upstream evidence reference cross this boundary.
 */
export function createSteelJackbotDeliveryTransport({
  endpoint,
  secret,
  fetchImpl = fetch,
  now = () => Date.now(),
  timeoutMs = 8_000,
  maxResponseBytes = 8_192,
  allowInsecureLoopback = false,
} = {}) {
  const url = parseEndpoint(endpoint, allowInsecureLoopback);
  if (typeof secret !== "string" || Buffer.byteLength(secret, "utf8") < 32 || secret.length > 512) {
    throw new TypeError("STEEL_JACKBOT_SHARED_SECRET_INVALID");
  }
  if (typeof fetchImpl !== "function" || typeof now !== "function" ||
      !Number.isSafeInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 30_000 ||
      !Number.isSafeInteger(maxResponseBytes) || maxResponseBytes < 256 || maxResponseBytes > 65_536) {
    throw new TypeError("STEEL_JACKBOT_TRANSPORT_CONFIG_INVALID");
  }

  async function publish(message) {
    if (!validEnvelope(message)) throw new TypeError("STEEL_JACKBOT_MESSAGE_INVALID");
    const body = canonical(message);
    if (Buffer.byteLength(body, "utf8") > 65_536) throw new TypeError("STEEL_JACKBOT_MESSAGE_TOO_LARGE");
    const timestamp = String(Date.parse(isoNow(now)));
    const signature = hmac(secret, timestamp + "\n" + body);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let response;
    let raw;
    try {
      response = await fetchImpl(url, {
        method: "POST",
        redirect: "error",
        signal: controller.signal,
        headers: {
          "content-type": "application/json",
          accept: "application/json",
          "x-kratt-timestamp": timestamp,
          "x-kratt-signature": signature,
          "cache-control": "no-store",
        },
        body,
      });
      raw = await response.text();
      if (Buffer.byteLength(raw, "utf8") > maxResponseBytes) throw new Error("STEEL_ACK_TOO_LARGE");
    } catch (error) {
      if (error?.message === "STEEL_ACK_TOO_LARGE") throw error;
      const failure = new Error(controller.signal.aborted ? "STEEL_ACK_TIMEOUT" : "STEEL_ACK_NETWORK_FAILED");
      failure.code = controller.signal.aborted ? "STEEL_ACK_TIMEOUT" : "STEEL_ACK_NETWORK_FAILED";
      throw failure;
    } finally {
      clearTimeout(timer);
    }
    if (!response.ok) {
      const failure = new Error("STEEL_ACK_HTTP_REJECTED");
      failure.code = "STEEL_ACK_HTTP_REJECTED";
      throw failure;
    }
    const contentType = response.headers?.get?.("content-type") ?? "";
    if (!/^application\/json(?:\s*;|$)/i.test(contentType)) throw new Error("STEEL_ACK_CONTENT_TYPE_INVALID");
    let receipt;
    try { receipt = JSON.parse(raw); } catch { throw new Error("STEEL_ACK_JSON_INVALID"); }
    if (!exact(receipt, ["status", "evidenceRef", "issuedAt", "signature"]) ||
        receipt.status !== "ACCEPTED" ||
        typeof receipt.evidenceRef !== "string" || !ID.test(receipt.evidenceRef) ||
        typeof receipt.issuedAt !== "string" || !Number.isFinite(Date.parse(receipt.issuedAt)) ||
        typeof receipt.signature !== "string" || !HEX.test(receipt.signature)) {
      throw new Error("STEEL_ACK_RECEIPT_INVALID");
    }
    return Object.freeze({
      status: receipt.status,
      evidenceRef: receipt.evidenceRef,
      issuedAt: receipt.issuedAt,
      signature: receipt.signature,
    });
  }

  async function verifyDeliveryEvidence(receipt, context) {
    if (!exact(receipt, ["status", "evidenceRef", "issuedAt", "signature"]) ||
        receipt.status !== "ACCEPTED" || typeof receipt.evidenceRef !== "string" || !ID.test(receipt.evidenceRef) ||
        typeof receipt.issuedAt !== "string" || !Number.isFinite(Date.parse(receipt.issuedAt)) ||
        typeof receipt.signature !== "string" || !HEX.test(receipt.signature) ||
        !exact(context, ["idempotencyKey", "bindingId", "connectionId", "sourceRef", "event"]) ||
        typeof context.idempotencyKey !== "string" || !ID.test(context.bindingId) ||
        typeof context.connectionId !== "string" || !ID.test(context.connectionId) ||
        !plain(context.event) || !DIGEST.test(context.event.payloadDigest)) return false;
    const issued = Date.parse(receipt.issuedAt);
    const current = Date.parse(isoNow(now));
    if (issued > current + 60_000 || current - issued > 5 * 60_000) return false;
    const expected = hmac(
      secret,
      receipt.issuedAt + "\n" + receipt.evidenceRef + "\n" +
      context.idempotencyKey + "\n" + context.event.payloadDigest,
    );
    return safeEqualHex(receipt.signature, expected);
  }

  return Object.freeze({ deliverySink: Object.freeze({ publish }), verifyDeliveryEvidence });
}

function validateReceiverMessage(message) {
  if (!validEnvelope(message)) return false;
  // Enforce payload-minimal event metadata; arbitrary payload/body fields are rejected by exact().
  return true;
}

/**
 * Portable Request -> Response receiver suitable for a STEEL Nitro route.
 * Pass a durable store implementing acceptEvent(); never pass provider credentials
 * or raw GitHub/GitLab bodies into this store.
 */
export function createSteelJackbotReceiver({
  store,
  secret,
  now = () => Date.now(),
  maxClockSkewMs = 5 * 60_000,
  maxBodyBytes = 65_536,
} = {}) {
  if (!store || typeof store.acceptEvent !== "function") throw new TypeError("STEEL_JACKBOT_INBOX_STORE_REQUIRED");
  if (typeof secret !== "string" || Buffer.byteLength(secret, "utf8") < 32 || secret.length > 512) {
    throw new TypeError("STEEL_JACKBOT_SHARED_SECRET_INVALID");
  }
  if (typeof now !== "function" || !Number.isSafeInteger(maxClockSkewMs) ||
      maxClockSkewMs < 10_000 || maxClockSkewMs > 10 * 60_000 ||
      !Number.isSafeInteger(maxBodyBytes) || maxBodyBytes < 1_024 || maxBodyBytes > 1_048_576) {
    throw new TypeError("STEEL_JACKBOT_RECEIVER_CONFIG_INVALID");
  }

  return Object.freeze({
    async handle(request) {
      const json = (status, body) => new Response(JSON.stringify(body), {
        status,
        headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" },
      });
      if (!request || request.method !== "POST") return json(405, { status: "REJECTED", code: "METHOD_NOT_ALLOWED" });
      if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get("content-type") ?? "")) {
        return json(415, { status: "REJECTED", code: "JSON_REQUIRED" });
      }
      const timestamp = request.headers.get("x-kratt-timestamp") ?? "";
      const signature = request.headers.get("x-kratt-signature") ?? "";
      if (!/^\d{13}$/.test(timestamp) || !HEX.test(signature)) return json(401, { status: "REJECTED", code: "AUTHENTICATION_REQUIRED" });
      const current = Date.parse(isoNow(now));
      if (Math.abs(current - Number(timestamp)) > maxClockSkewMs) return json(401, { status: "REJECTED", code: "REQUEST_EXPIRED" });
      let raw;
      try { raw = Buffer.from(await request.arrayBuffer()); } catch { return json(400, { status: "REJECTED", code: "BODY_INVALID" }); }
      if (raw.length > maxBodyBytes) return json(413, { status: "REJECTED", code: "BODY_TOO_LARGE" });
      const rawText = raw.toString("utf8");
      if (!safeEqualHex(signature, hmac(secret, timestamp + "\n" + rawText))) {
        return json(401, { status: "REJECTED", code: "SIGNATURE_INVALID" });
      }
      let message;
      try { message = JSON.parse(rawText); } catch { return json(400, { status: "REJECTED", code: "JSON_INVALID" }); }
      if (!validateReceiverMessage(message)) return json(400, { status: "REJECTED", code: "EVENT_ENVELOPE_INVALID" });
      let stored;
      const receivedAt = isoNow(now);
      try {
        stored = await store.acceptEvent({
          idempotencyKey: message.idempotencyKey,
          bindingId: message.bindingId,
          connectionId: message.connectionId,
          sourceRef: message.sourceRef,
          event: message.event,
          receivedAt,
        });
      } catch {
        return json(503, { status: "UNAVAILABLE", code: "INBOX_PERSISTENCE_FAILED" });
      }
      if (!stored || stored.ok !== true || typeof stored.evidenceRef !== "string" || !ID.test(stored.evidenceRef)) {
        return json(503, { status: "UNAVAILABLE", code: "INBOX_PERSISTENCE_FAILED" });
      }
      const issuedAt = isoNow(now);
      const signatureValue = hmac(
        secret,
        issuedAt + "\n" + stored.evidenceRef + "\n" +
        message.idempotencyKey + "\n" + message.event.payloadDigest,
      );
      return json(202, {
        status: "ACCEPTED",
        evidenceRef: stored.evidenceRef,
        issuedAt,
        signature: signatureValue,
      });
    },
  });
}

/**
 * SQL adapter for STEEL's getSql() surface. The table DDL is in
 * docs/integrations/STEEL-JACKBOT-INBOX-POSTGRES.sql.
 */
export function createSqlSteelJackbotInboxStore(sql) {
  if (!sql || typeof sql.query !== "function") throw new TypeError("STEEL_JACKBOT_SQL_CONTRACT_REQUIRED");
  return Object.freeze({
    async acceptEvent(record) {
      const evidenceRef = "steel-jackbot-ack:" + sha256(record.idempotencyKey + "\n" + record.event.payloadDigest);
      const inserted = await sql.query(
        "INSERT INTO kratt_jackbot_event_inbox (idempotency_key,binding_id,connection_id,source_ref,event_id,event_type,correlation_id,occurred_at,payload_digest,source_evidence_ref,received_at,evidence_ref) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) ON CONFLICT (idempotency_key) DO NOTHING RETURNING evidence_ref,payload_digest",
        [
          record.idempotencyKey, record.bindingId, record.connectionId, record.sourceRef,
          record.event.eventId, record.event.eventType, record.event.correlationId,
          record.event.occurredAt, record.event.payloadDigest, record.event.evidenceRef,
          record.receivedAt, evidenceRef,
        ],
      );
      if (inserted.length === 1) return Object.freeze({ ok: true, duplicate: false, evidenceRef });
      const existing = await sql.query(
        "SELECT evidence_ref,payload_digest,binding_id,source_ref FROM kratt_jackbot_event_inbox WHERE idempotency_key=$1 LIMIT 1",
        [record.idempotencyKey],
      );
      const row = existing[0];
      if (!row || row.payload_digest !== record.event.payloadDigest ||
          row.binding_id !== record.bindingId || row.source_ref !== record.sourceRef) {
        return Object.freeze({ ok: false, reason: "IDEMPOTENCY_COLLISION" });
      }
      return Object.freeze({ ok: true, duplicate: true, evidenceRef: row.evidence_ref });
    },
  });
}

export function createInMemorySteelJackbotInboxStore() {
  const records = new Map();
  return Object.freeze({
    async acceptEvent(record) {
      const evidenceRef = "steel-jackbot-ack:" + sha256(record.idempotencyKey + "\n" + record.event.payloadDigest);
      const existing = records.get(record.idempotencyKey);
      if (existing) {
        if (existing.payloadDigest !== record.event.payloadDigest ||
            existing.bindingId !== record.bindingId || existing.sourceRef !== record.sourceRef) {
          return Object.freeze({ ok: false, reason: "IDEMPOTENCY_COLLISION" });
        }
        return Object.freeze({ ok: true, duplicate: true, evidenceRef: existing.evidenceRef });
      }
      records.set(record.idempotencyKey, {
        payloadDigest: record.event.payloadDigest,
        bindingId: record.bindingId,
        sourceRef: record.sourceRef,
        evidenceRef,
      });
      return Object.freeze({ ok: true, duplicate: false, evidenceRef });
    },
    size() { return records.size; },
  });
}
