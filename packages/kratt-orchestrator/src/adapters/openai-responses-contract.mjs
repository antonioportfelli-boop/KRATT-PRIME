import { createHash } from "node:crypto";

// Pure wire contract. No credential resolution, network calls or execution authority.
export const OPENAI_RESPONSES_SPEC = Object.freeze({
  providerId: "openai",
  adapterId: "openai-responses",
  capabilityId: "openai.responses.generate",
  endpoint: "https://api.openai.com/v1/responses",
  httpMethod: "POST",
  schemaVersion: "openai-responses/v1",
});
const MAX_INPUT_BYTES = 65536;
const MAX_RESPONSE_BYTES = 1048576;
const MODEL = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/;
const ID = /^resp_[a-zA-Z0-9_-]{1,200}$/;
const fail = code => { throw new TypeError(code); };
const digest = value => "sha256:" + createHash("sha256").update(value, "utf8").digest("hex");
function exact(value, keys) {
  if (!value || typeof value !== "object" || Object.getPrototypeOf(value) !== Object.prototype) return false;
  const own = Reflect.ownKeys(value);
  return own.length === keys.length && keys.every(key => {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    return descriptor?.enumerable === true && Object.hasOwn(descriptor, "value");
  });
}
function boundedInteger(value, max) {
  return Number.isSafeInteger(value) && value >= 1 && value <= max;
}
function tokenCount(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

// Limits and model allowlist are host configuration, not caller grants.
// These are shape/output bounds, not a financial reservation or authorization.
export function prepareOpenAIResponsesRequest(input, limits) {
  if (!exact(limits, ["allowedModels", "maxInputBytes", "maxOutputTokens"]) ||
      !Array.isArray(limits.allowedModels) || limits.allowedModels.length < 1 ||
      limits.allowedModels.length > 32 ||
      Array.from(limits.allowedModels).some(m => typeof m !== "string" || !MODEL.test(m)) ||
      !boundedInteger(limits.maxInputBytes, MAX_INPUT_BYTES) ||
      !boundedInteger(limits.maxOutputTokens, 32768)) fail("OPENAI_LIMITS_INVALID");
  if (!exact(input, ["model", "input", "maxOutputTokens"])) fail("OPENAI_INPUT_SHAPE_INVALID");
  if (typeof input.model !== "string" || !limits.allowedModels.includes(input.model)) fail("OPENAI_MODEL_DENIED");
  if (typeof input.input !== "string" || !input.input.trim() ||
      Buffer.byteLength(input.input, "utf8") > limits.maxInputBytes) fail("OPENAI_INPUT_SIZE_INVALID");
  if (!boundedInteger(input.maxOutputTokens, limits.maxOutputTokens)) fail("OPENAI_OUTPUT_LIMIT_INVALID");
  const body = JSON.stringify({
    model: input.model,
    input: input.input,
    max_output_tokens: input.maxOutputTokens,
    store: false,
  });
  return Object.freeze({ endpoint: OPENAI_RESPONSES_SPEC.endpoint, method: "POST",
    body, requestDigest: digest(body) });
}

// Parse bounded text only; never return a provider error body or tool call.
// A valid response is not a trusted statement or an execution receipt.
export function parseOpenAIResponsesResult(raw, { expectedModel, maxOutputTokens } = {}) {
  if (typeof expectedModel !== "string" || !MODEL.test(expectedModel) ||
      !boundedInteger(maxOutputTokens, 32768)) fail("OPENAI_EXPECTATION_INVALID");
  if (typeof raw !== "string" || Buffer.byteLength(raw, "utf8") > MAX_RESPONSE_BYTES)
    fail("OPENAI_RESPONSE_SIZE_INVALID");
  let value;
  try { value = JSON.parse(raw); } catch { fail("OPENAI_RESPONSE_JSON_INVALID"); }
  if (!value || value.object !== "response" || typeof value.id !== "string" ||
      !ID.test(value.id) || typeof value.model !== "string" || value.model !== expectedModel ||
      value.status !== "completed" || value.error != null || value.incomplete_details != null ||
      !Array.isArray(value.output)) fail("OPENAI_RESPONSE_NOT_ACCEPTED");
  const usage = value.usage;
  if (!usage || !tokenCount(usage.input_tokens) || !tokenCount(usage.output_tokens) ||
      !tokenCount(usage.total_tokens) || usage.total_tokens !== usage.input_tokens + usage.output_tokens ||
      usage.output_tokens > maxOutputTokens) fail("OPENAI_USAGE_INVALID");
  const chunks = [];
  for (const item of value.output) {
    if (item?.type === "reasoning") continue;
    if (item?.type !== "message" || item.role !== "assistant" ||
        item.status !== "completed" || !Array.isArray(item.content)) fail("OPENAI_OUTPUT_TYPE_DENIED");
    for (const part of item.content) {
      if (part?.type !== "output_text" || typeof part.text !== "string")
        fail("OPENAI_OUTPUT_TYPE_DENIED");
      chunks.push(part.text);
    }
  }
  const outputText = chunks.join("\n");
  if (!outputText.trim()) fail("OPENAI_OUTPUT_EMPTY");
  return Object.freeze({ provider: "openai", responseId: value.id, model: value.model,
    outputText, responseDigest: digest(raw),
    usage: Object.freeze({ inputTokens: usage.input_tokens, outputTokens: usage.output_tokens,
      totalTokens: usage.total_tokens }) });
}
