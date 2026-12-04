import { performance } from "node:perf_hooks";

const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,191}$/;
const ERROR_CODE = /^[A-Z0-9_:-]{1,96}$/;
const DURABLE_RECEIPT = /^sha256:[a-f0-9]{64}$/;
const TERMINAL_ERRORS = new Set([
  "PROVIDER_AUTHORIZATION_FAILED", "PROVIDER_RESOURCE_NOT_FOUND", "PROVIDER_REQUEST_REJECTED",
  "PROVIDER_CONTENT_TYPE_INVALID", "PROVIDER_RESPONSE_INVALID", "PROVIDER_PAGINATION_RESPONSE_INVALID",
  "PROVIDER_PAGINATION_LINK_INVALID", "READ_AUTHORIZATION_DENIED", "READ_OPERATION_UNSUPPORTED",
  "READ_TARGET_INVALID", "PRINCIPAL_BINDING_INVALID", "IDEMPOTENCY_KEY_MISMATCH",
  "PROVIDER_NOT_CONNECTED", "PROVIDER_NOT_AUTHENTICATED", "PROVIDER_CREDENTIAL_UNAVAILABLE",
]);

function taskCorrelationId(item) {
  const value = item?.correlation_id ?? item?.payload?.correlation_id ?? item?.payload?.task?.task_id ?? item?.payload?.task_id;
  return typeof value === "string" && ID.test(value) ? value : null;
}

function normalizedErrorCode(value, fallback) {
  return typeof value === "string" && ERROR_CODE.test(value) ? value : fallback;
}

/**
 * At-least-once worker. Provider adapters MUST honor stable idempotency keys.
 * Telemetry is optional and non-authoritative; the outbox store remains the
 * source of truth for durable intent and delivery outcome.
 */
export function createOutboxWorker({
  store,
  adapters,
  workerId,
  actorId,
  maxAttempts = 8,
  telemetry,
  now = () => new Date(),
  random = Math.random,
  retryBaseMs = 1_000,
  retryMaxMs = 3_600_000,
  retryJitterRatio = 0.2,
} = {}) {
  if (!store || typeof store.claimOutbox !== "function" ||
      typeof store.finishOutbox !== "function" || typeof store.retryOutbox !== "function") {
    throw new TypeError("OUTBOX_STORE_REQUIRED");
  }
  if (!adapters || Object.getPrototypeOf(adapters) !== Object.prototype) {
    throw new TypeError("OUTBOX_ADAPTER_REGISTRY_REQUIRED");
  }
  if (typeof workerId !== "string" || !workerId ||
      typeof actorId !== "string" || !actorId) {
    throw new TypeError("OUTBOX_WORKER_IDENTITY_REQUIRED");
  }
  if (telemetry !== undefined && telemetry !== null &&
      (typeof telemetry.recordSecurityEvent !== "function" ||
       typeof telemetry.observe !== "function")) {
    throw new TypeError("OUTBOX_TELEMETRY_INVALID");
  }
  if (typeof now !== "function" || typeof random !== "function" ||
      !Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 32 ||
      !Number.isSafeInteger(retryBaseMs) || retryBaseMs < 50 || retryBaseMs > 60_000 ||
      !Number.isSafeInteger(retryMaxMs) || retryMaxMs < retryBaseMs || retryMaxMs > 3_600_000 ||
      typeof retryJitterRatio !== "number" || !Number.isFinite(retryJitterRatio) ||
      retryJitterRatio < 0 || retryJitterRatio > 0.5) {
    throw new TypeError("OUTBOX_RETRY_POLICY_INVALID");
  }

  function retryAtFor(item, retryAfterMs = null) {
    const current = now();
    const currentMs = current instanceof Date ? current.getTime()
      : typeof current === "number" ? current : Date.parse(current);
    if (!Number.isFinite(currentMs)) throw new TypeError("OUTBOX_RETRY_CLOCK_INVALID");
    const attempt = Number.isSafeInteger(item?.attempts) && item.attempts > 0 ? item.attempts : 1;
    const exponential = Math.min(retryMaxMs, retryBaseMs * (2 ** Math.min(attempt - 1, 20)));
    const sample = random();
    if (typeof sample !== "number" || !Number.isFinite(sample) || sample < 0 || sample > 1) {
      throw new TypeError("OUTBOX_RETRY_RANDOM_INVALID");
    }
    const factor = 1 - retryJitterRatio + (2 * retryJitterRatio * sample);
    let delay = Math.min(retryMaxMs, Math.round(exponential * factor));
    if (Number.isSafeInteger(retryAfterMs) && retryAfterMs >= 0) {
      delay = Math.min(retryMaxMs, Math.max(delay, Math.min(retryAfterMs, retryMaxMs)));
    }
    return new Date(currentMs + delay).toISOString();
  }

  function isRetryable(error, code) {
    if (error?.retryable === true) return true;
    if (error?.retryable === false || TERMINAL_ERRORS.has(code)) return false;
    return true;
  }

  async function recordTerminalFailure(item, code, duration) {
    const finished = await store.finishOutbox({
      outboxId: item.outbox_id,
      leaseToken: item.lease_token,
      actorId,
      taskId: item.payload?.task?.task_id ?? item.payload?.task_id,
      outcome: { status: "FAILED", audit_result: { status: "failed", code } },
    });
    observe(duration, "failed", code);
    if (!finished?.ok) {
      emit("worker.lease_failed", item, "failed", "OUTBOX_LEASE_LOST", duration);
      return { outbox_id: item.outbox_id, status: "LEASE_LOST", code };
    }
    emit("dispatch.failed", item, "failed", code, duration, finished.durable_receipt);
    return { outbox_id: item.outbox_id, status: "RECORDED", code };
  }

  function emit(name, item, outcome, reason, durationMs = null, durableReceipt = null) {
    const correlationId = taskCorrelationId(item);
    if (!telemetry || !correlationId) return;
    try {
      telemetry.recordSecurityEvent({
        name,
        correlationId,
        component: "outbox-worker",
        outcome,
        reason,
        ...(durationMs === null ? {} : { durationMs }),
        ...(DURABLE_RECEIPT.test(durableReceipt ?? "") ? { durableReceipt } : {})
      });
    } catch { /* telemetry must not change outbox state or delivery */ }
  }

  function observe(durationMs, outcome, reason) {
    if (!telemetry) return;
    try {
      telemetry.observe("kratt.outbox.provider_dispatch.duration", durationMs, {
        component: "outbox-worker",
        outcome,
        reason
      });
    } catch { /* telemetry is non-authoritative */ }
  }

  async function runOnce({ limit = 10, leaseSeconds = 60 } = {}) {
    const claimed = await store.claimOutbox({ workerId, limit, leaseSeconds });
    const results = [];

    for (const item of claimed) {
      const adapter = Object.hasOwn(adapters,item.provider) ? adapters[item.provider] : null;
      if (!adapter || typeof adapter.dispatch !== "function") {
        const retry = await store.retryOutbox({
          outboxId: item.outbox_id,
          leaseToken: item.lease_token,
          errorCode: "PROVIDER_ADAPTER_UNAVAILABLE",
          maxAttempts,
          retryAt: retryAtFor(item),
        });
        emit("dispatch.failed", item, "failed", "PROVIDER_ADAPTER_UNAVAILABLE");
        results.push({ outbox_id: item.outbox_id, status: "RETRY_SCHEDULED", retry });
        continue;
      }

      const started = performance.now();
      const execution = Object.freeze({
        outboxId: item.outbox_id,
        leaseToken: item.lease_token,
        workerId,
        provider: item.provider,
        idempotencyKey: item.idempotency_key,
        correlationId: item.correlation_id ?? taskCorrelationId(item),
      });
      try {
        const result = await adapter.dispatch({
          payload: item.payload,
          idempotencyKey: item.idempotency_key,
          execution,
        });
        const duration = performance.now() - started;
        const valid = result && typeof result === "object" &&
          ["accepted", "completed", "failed"].includes(result.status);
        const failureCode = result?.status === "failed"
          ? normalizedErrorCode(result.code, "PROVIDER_REJECTED")
          : null;
        const outcomeStatus = valid && result.status !== "failed" ? "COMPLETED" : "FAILED";
        const outcome = valid
          ? {
              status: outcomeStatus,
              audit_result: {
                status: result.status,
                ...(failureCode ? { code: failureCode } : {}),
              },
            }
          : { status: "FAILED", audit_result: { status: "invalid_result" } };
        const finished = await store.finishOutbox({
          outboxId: item.outbox_id,
          leaseToken: item.lease_token,
          actorId,
          taskId: item.payload?.task?.task_id ?? item.payload?.task_id,
          outcome
        });
        const reason = valid
          ? (failureCode ?? (result.status === "completed" ? "PROVIDER_RESULT_COMPLETED" : "PROVIDER_RESULT_ACCEPTED"))
          : "INVALID_PROVIDER_RESULT";
        observe(duration, outcomeStatus === "COMPLETED" ? "completed" : "failed", reason);

        if (!finished.ok) {
          emit("worker.lease_failed", item, "failed", "OUTBOX_LEASE_LOST", duration);
          emit("lease.fenced", item, "failed", "OUTBOX_LEASE_LOST", duration);
          results.push({ outbox_id: item.outbox_id, status: "LEASE_LOST" });
        } else if (outcomeStatus === "COMPLETED") {
          if (DURABLE_RECEIPT.test(finished.durable_receipt ?? "")) {
            emit("dispatch.completed", item, "completed", reason, duration, finished.durable_receipt);
            results.push({ outbox_id: item.outbox_id, status: "RECORDED" });
          } else {
            results.push({ outbox_id: item.outbox_id, status: "RECORDED", telemetry: "DURABLE_RECEIPT_MISSING" });
          }
        } else {
          emit("dispatch.failed", item, "failed", reason, duration, finished.durable_receipt);
          results.push({ outbox_id: item.outbox_id, status: "RECORDED", code: reason });
        }
      } catch (error) {
        const duration = performance.now() - started;
        const errorCode = normalizedErrorCode(error?.code, "PROVIDER_DISPATCH_FAILED");
        if (!isRetryable(error, errorCode)) {
          results.push(await recordTerminalFailure(item, errorCode, duration));
          continue;
        }
        const retry = await store.retryOutbox({
          outboxId: item.outbox_id,
          leaseToken: item.lease_token,
          errorCode,
          maxAttempts,
          retryAt: retryAtFor(item, error?.retryAfterMs ?? null),
        });
        observe(duration, "failed", errorCode);
        const eventName = ["PROVIDER_TIMEOUT", "ETIMEDOUT", "ETIMED_OUT", "REQUEST_TIMEOUT"].includes(errorCode)
          ? "provider.timeout"
          : "dispatch.failed";
        emit(eventName, item, "failed", eventName === "provider.timeout" ? "PROVIDER_TIMEOUT" : errorCode, duration);
        results.push({
          outbox_id: item.outbox_id,
          status: retry?.reason === "LEASE_LOST" ? "LEASE_LOST" : "RETRY_SCHEDULED",
          retry, code: errorCode,
        });
      }
    }

    return { claimed: claimed.length, results };
  }

  return Object.freeze({ runOnce });
}
