import { randomUUID } from "node:crypto";
import { validateTaskEnvelope } from "../../../kratt-core/src/contracts.mjs";
import { canonicalTaskDigest } from "../../../kratt-core/src/policy.mjs";
import { prepareOpenAIResponsesRequest, parseOpenAIResponsesResult, OPENAI_RESPONSES_SPEC } from "./openai-responses-contract.mjs";

const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,191}$/;
const DIGEST = /^sha256:[a-f0-9]{64}$/;
const fail = code => Object.freeze({status: "failed", code});
const validId = x => typeof x === "string" && ID.test(x);
const required = ["verifyOutboxIntent", "loadInput", "authorizeInference", "reserveAndClaim",
  "resolveCredential", "commitVerifiedOutcome", "markUncertain"];
const endpoint = OPENAI_RESPONSES_SPEC.endpoint;

async function boundedBody(response, maxBytes) {
  const size = response.headers?.get("content-length");
  if (size !== null && size !== undefined && (!/^\d+$/.test(size) || Number(size) > maxBytes))
    throw new Error("BODY_LIMIT");
  if (!response.body?.getReader) throw new Error("STREAM_REQUIRED");
  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8", {fatal:true});
  let bytes = 0, text = "";
  try {
    for (;;) {
      const {done, value} = await reader.read();
      if (done) return text + decoder.decode();
      bytes += value.byteLength;
      if (bytes > maxBytes) throw new Error("BODY_LIMIT");
      text += decoder.decode(value, {stream:true});
    }
  } catch (error) {
    // Do not wait for cancellation to finish.
    void reader.cancel().catch(() => {});
    throw error;
  } finally { reader.releaseLock(); }
}

/**
 * Server-only opt-in adapter for the existing createOutboxWorker dispatch port.
 * Host ports are trusted composition dependencies, not task-controlled callbacks.
 * reserveAndClaim MUST atomically reserve worst-case spend and a permanent
 * one-attempt fence in the existing durable authority; replay must never grant
 * another claim. commitVerifiedOutcome MUST settle usage, persist result and
 * evidence, and verify provenance before returning a bound receipt.
 * No global GET policy changes, registration, default credentials or live enablement.
 */
export function createGovernedOpenAIInferenceAdapter(options = {}) {
  const { enabled = false, limits, timeoutMs = 8000, maxResponseBytes = 1048576,
    fetchImpl = globalThis.fetch } = options;
  if (typeof enabled !== "boolean" || !Number.isInteger(timeoutMs) || timeoutMs < 50 || timeoutMs > 30000 ||
      !Number.isInteger(maxResponseBytes) || maxResponseBytes < 1024 || maxResponseBytes > 1048576 ||
      typeof fetchImpl !== "function") throw new TypeError("OPENAI_HOST_CONFIG_INVALID");
  if (enabled && required.some(name => typeof options[name] !== "function"))
    throw new TypeError("OPENAI_TRUSTED_HOST_PORTS_REQUIRED");
  // Snapshot host configuration and dependencies; request payload cannot replace them.
  const ports = Object.freeze(Object.fromEntries(required.map(name => [name, options[name]])));
  const hostLimits = limits === undefined ? undefined : structuredClone(limits);

  async function dispatch({payload, idempotencyKey, execution} = {}) {
    if (!enabled) return fail("OPENAI_INFERENCE_DISABLED");
    let binding, reservationId, claimAttempted = false, providerRequestId = null;
    try {
      const checked = validateTaskEnvelope(payload?.task);
      if (!checked.ok) return fail("OPENAI_TASK_INVALID");
      const task = checked.value;
      const principalRef = payload?.principal?.id;
      if (!validId(principalRef) || task.actor !== principalRef ||
          task.action !== OPENAI_RESPONSES_SPEC.capabilityId ||
          task.constraints.provider !== "openai" || task.target.resource_type !== "ai-model" ||
          task.target.resource_id !== task.constraints.model ||
          !task.requested_authority.includes("ai.inference") ||
          !DIGEST.test(task.constraints.inputDigest ?? "")) return fail("OPENAI_TASK_BINDING_INVALID");
      const taskDigest = canonicalTaskDigest(task);
      if (!DIGEST.test(taskDigest ?? "") || idempotencyKey !== "kratt:" + task.task_id + ":" + taskDigest.slice(7) ||
          execution?.provider !== "openai" || execution.idempotencyKey !== idempotencyKey ||
          !validId(execution.outboxId) || !validId(execution.workerId) || !validId(execution.leaseToken) ||
          !validId(execution.correlationId)) return fail("OPENAI_OUTBOX_BINDING_INVALID");
      const intent = Object.freeze({outboxId:execution.outboxId, leaseToken:execution.leaseToken,
        workerId:execution.workerId, provider:"openai", principalRef, taskId:task.task_id,
        operationId:task.action, target:Object.freeze({...task.target}), requestDigest:taskDigest, idempotencyKey});
      if (await ports.verifyOutboxIntent(intent) !== true) return fail("OPENAI_INTENT_DENIED");
      // Load input by authorized task reference, not an arbitrary payload field.
      // inputDigest in the signed task binds the exact serialized API request.
      const input = await ports.loadInput(Object.freeze({principalRef, taskId:task.task_id, inputDigest:task.constraints.inputDigest}));
      if (input?.model !== task.constraints.model || input?.maxOutputTokens !== task.constraints.maxOutputTokens ||
          !Number.isInteger(input?.maxOutputTokens) || input.maxOutputTokens < 16)
        return fail("OPENAI_REQUEST_BINDING_INVALID");
      const request = prepareOpenAIResponsesRequest(input, hostLimits);
      if (request.requestDigest !== task.constraints.inputDigest) return fail("OPENAI_REQUEST_BINDING_INVALID");
      binding = Object.freeze({...intent, taskDigest, requestDigest:request.requestDigest,
        model:input.model, maxOutputTokens:input.maxOutputTokens, inputBytes:Buffer.byteLength(input.input,"utf8"),
        correlationId:execution.correlationId, endpoint, method:"POST"});
      const authorization = await ports.authorizeInference(binding);
      if (authorization?.decision !== "ALLOW" || authorization.requestDigest !== binding.requestDigest ||
          authorization.taskDigest !== taskDigest || authorization.principalRef !== principalRef ||
          !validId(authorization.accountRef) || !validId(authorization.authorizationRef))
        return fail("OPENAI_ADMISSION_DENIED");
      if (!Number.isSafeInteger(authorization.inputTokenCeiling) || authorization.inputTokenCeiling < 1)
        return fail("OPENAI_ADMISSION_DENIED");
      binding = Object.freeze({...binding, accountRef:authorization.accountRef, authorizationRef:authorization.authorizationRef,
        inputTokenCeiling:authorization.inputTokenCeiling, clientRequestId:randomUUID()});
      let key;
      try {
        key = await ports.resolveCredential(Object.freeze({principalRef, accountRef:binding.accountRef,
          provider:"openai", authorizationRef:binding.authorizationRef}));
      } catch { return fail("OPENAI_CREDENTIAL_UNAVAILABLE"); }
      if (typeof key !== "string" || key.length < 16 || key.length > 1024 || !/^[\x21-\x7e]+$/.test(key))
        return fail("OPENAI_CREDENTIAL_UNAVAILABLE");
      if (await ports.verifyOutboxIntent(intent) !== true) return fail("OPENAI_LEASE_LOST_PRE_CLAIM");
      // This call is the durable point of no return. Even uncertain commit must
      // not be retried by this adapter. Port must validate active lease and approval.
      // Crossing this call is a point of uncertainty: a durable transaction may
      // commit even when its response is lost. Never classify a thrown/malformed
      // result as safely pre-dispatch; reconcile against the permanent claim fence.
      claimAttempted = true;
      const claim = await ports.reserveAndClaim(binding);
      if (claim?.status === "DENIED" || claim?.status === "REPLAY")
        return fail("OPENAI_RESERVATION_OR_REPLAY_DENIED");
      if (claim?.status !== "CLAIMED")
        throw new Error("RESERVATION_OUTCOME_UNCERTAIN");
      if (claim.idempotencyKey !== idempotencyKey || claim.clientRequestId !== binding.clientRequestId ||
          claim.requestDigest !== binding.requestDigest || !validId(claim.reservationId))
        throw new Error("RESERVATION_BINDING_UNCERTAIN");
      reservationId = claim.reservationId;
      binding = Object.freeze({...binding, reservationId});
      if (await ports.verifyOutboxIntent(intent) !== true) throw new Error("LEASE");
      const signal = AbortSignal.timeout(timeoutMs);
      // One network attempt, fixed endpoint, no redirects and no tools.
      const response = await fetchImpl(endpoint, {method:"POST", redirect:"error", signal,
        headers:{"Authorization":"Bearer " + key, "Content-Type":"application/json", "Accept":"application/json",
          "X-Client-Request-Id":binding.clientRequestId},
        body:request.body});
      const traceId = response.headers?.get("x-request-id");
      if (validId(traceId)) providerRequestId = traceId;
      if (!response.ok) {
        void response.body?.cancel().catch(() => {});
        throw new Error("HTTP");
      }
      const result = parseOpenAIResponsesResult(await boundedBody(response,maxResponseBytes),
        {expectedModel:binding.model,maxOutputTokens:binding.maxOutputTokens});
      if (signal.aborted || await ports.verifyOutboxIntent(intent) !== true) throw new Error("LEASE");
      // The durable host must store output separately and verify evidence before returning.
      const receipt = await ports.commitVerifiedOutcome(Object.freeze({binding, result, providerRequestId}));
      if (receipt?.status !== "VERIFIED" || receipt.clientRequestId !== binding.clientRequestId || receipt.requestDigest !== binding.requestDigest ||
          receipt.responseDigest !== result.responseDigest || receipt.reservationId !== reservationId ||
          !DIGEST.test(receipt.receiptDigest ?? "")) throw new Error("EVIDENCE");
      return Object.freeze({status:"completed", provider_reference:result.responseId, result_digest:receipt.receiptDigest});
    } catch {
      if (claimAttempted) {
        try {
          await ports.markUncertain(Object.freeze({
            binding, reservationId: reservationId ?? null,
            claimState: reservationId ? "CLAIMED" : "UNKNOWN", providerRequestId,
            idempotencyKey: binding?.idempotencyKey ?? idempotencyKey ?? null,
            code:"OPENAI_RECONCILIATION_REQUIRED",
          }));
        } catch { /* never retry; the durable reservation/claim must be reconciled */ }
        return fail("OPENAI_RECONCILIATION_REQUIRED");
      }
      return fail("OPENAI_PRE_DISPATCH_BLOCKED");
    }
  }
  return Object.freeze({dispatch});
}
