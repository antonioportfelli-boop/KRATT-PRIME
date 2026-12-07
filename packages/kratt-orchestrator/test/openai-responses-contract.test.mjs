import test from "node:test";
import assert from "node:assert/strict";
import { prepareOpenAIResponsesRequest, parseOpenAIResponsesResult } from "../src/adapters/openai-responses-contract.mjs";
import { listProviderCapabilityRecords, resolveProviderCapability } from "../src/adapters/provider-capability-registry.mjs";

const limits = { allowedModels: ["test-model"], maxInputBytes: 64, maxOutputTokens: 32 };
const input = { model: "test-model", input: "Review evidence", maxOutputTokens: 16 };
const expected = { expectedModel: "test-model", maxOutputTokens: 16 };
const fixture = () => ({ object: "response", id: "resp_fixture", model: "test-model",
  status: "completed", error: null, incomplete_details: null,
  output: [{ type: "message", role: "assistant", status: "completed",
    content: [{ type: "output_text", text: "Evidence unverified." }] }],
  usage: { input_tokens: 8, output_tokens: 4, total_tokens: 12 } });

test("OpenAI request is deterministic, fixed POST, stateless and credential-free", () => {
  const request = prepareOpenAIResponsesRequest(input, limits);
  assert.equal(request.endpoint, "https://api.openai.com/v1/responses");
  assert.equal(request.method, "POST");
  assert.deepEqual(JSON.parse(request.body), { model: "test-model", input: "Review evidence", max_output_tokens: 16, store: false });
  assert.match(request.requestDigest, /^sha256:[a-f0-9]{64}$/);
  assert.deepEqual(request, prepareOpenAIResponsesRequest(input, limits));
  assert.equal(Object.hasOwn(request, "headers"), false);
});
test("rejects caller tools, URLs, credentials and model overrides", () => {
  for (const extra of [{ tools: [] }, { endpoint: "https://example.invalid" }, { apiKey: "test-secret" }])
    assert.throws(() => prepareOpenAIResponsesRequest({ ...input, ...extra }, limits), /OPENAI_INPUT_SHAPE_INVALID/);
  assert.throws(() => prepareOpenAIResponsesRequest({ ...input, model: "other" }, limits), /OPENAI_MODEL_DENIED/);
});
test("rejects absent limits, oversized input and excessive output", () => {
  assert.throws(() => prepareOpenAIResponsesRequest(input), /OPENAI_LIMITS_INVALID/);
  assert.throws(() => prepareOpenAIResponsesRequest({ ...input, input: "õ".repeat(33) }, limits), /OPENAI_INPUT_SIZE_INVALID/);
  assert.throws(() => prepareOpenAIResponsesRequest({ ...input, maxOutputTokens: 33 }, limits), /OPENAI_OUTPUT_LIMIT_INVALID/);
});
test("normalizes completed text and usage without granting authority", () => {
  const raw = JSON.stringify(fixture());
  const result = parseOpenAIResponsesResult(raw, expected);
  assert.equal(result.outputText, "Evidence unverified.");
  assert.deepEqual(result.usage, { inputTokens: 8, outputTokens: 4, totalTokens: 12 });
  assert.match(result.responseDigest, /^sha256:[a-f0-9]{64}$/);
  assert.equal(Object.hasOwn(result, "decision"), false);
});
test("rejects provider failure, incomplete output and model mismatch", () => {
  for (const change of [{ status: "incomplete" }, { error: { message: "secret" } }, { model: "other" }])
    assert.throws(() => parseOpenAIResponsesResult(JSON.stringify({ ...fixture(), ...change }), expected), /OPENAI_RESPONSE_NOT_ACCEPTED/);
});
test("rejects inconsistent usage, excess tokens, tool calls and refusals", () => {
  assert.throws(() => parseOpenAIResponsesResult(JSON.stringify({ ...fixture(), usage: { input_tokens: 8, output_tokens: 17, total_tokens: 25 } }), expected), /OPENAI_USAGE_INVALID/);
  assert.throws(() => parseOpenAIResponsesResult(JSON.stringify({ ...fixture(), usage: { input_tokens: 8, output_tokens: 4, total_tokens: 13 } }), expected), /OPENAI_USAGE_INVALID/);
  assert.throws(() => parseOpenAIResponsesResult(JSON.stringify({ ...fixture(), output: [{ type: "function_call" }] }), expected), /OPENAI_OUTPUT_TYPE_DENIED/);
  const refusal = fixture(); refusal.output[0].content = [{ type: "refusal", refusal: "no" }];
  assert.throws(() => parseOpenAIResponsesResult(JSON.stringify(refusal), expected), /OPENAI_OUTPUT_TYPE_DENIED/);
});
test("OpenAI inference appears in the shared inventory but cannot resolve as READ or WRITE", () => {
  const provider = listProviderCapabilityRecords().find(p => p.providerId === "openai");
  assert.equal(provider.state, "BLOCKED");
  assert.equal(provider.capabilities[0].operation, "INFERENCE");
  assert.equal(provider.capabilities[0].executionStatus, "BLOCKED_BY_GET_ONLY_POLICY");
  for (const permissionLevel of ["READ", "WRITE", "INFERENCE"]) {
    assert.equal(resolveProviderCapability({ providerId: "openai", adapterId: "openai-responses", capabilityId: "openai.responses.generate", permissionLevel }).allowed, false);
  }
});
