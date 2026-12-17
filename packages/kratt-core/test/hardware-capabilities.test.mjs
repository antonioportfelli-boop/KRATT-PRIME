import test from "node:test";
import assert from "node:assert/strict";
import { validateHardwareSnapshot, proposeComputeRoute, classifyRuntimeState, proposeModelRoute } from "../src/hardware-capabilities.mjs";

const sample = () => ({
  schemaVersion: "0.2.0", platform: "linux", architecture: "x86_64", observedAt: 1794000000000,
  devices: [
    { id: "cpu0", kind: "CPU", state: "AVAILABLE", backends: [{ id: "onnx-cpu", kind: "ONNXRuntime-CPU", state: "AVAILABLE", stages: ["PREFILL", "DECODE"] }] },
    { id: "gpu0", kind: "GPU", state: "AVAILABLE", backends: [{ id: "vulkan", kind: "Vulkan", state: "AVAILABLE", stages: ["PREFILL", "DECODE", "VISION"] }] },
    { id: "npu0", kind: "NPU", state: "DETECTED", backends: [{ id: "openvino-npu", kind: "OpenVINO", state: "AVAILABLE", stages: ["PREFILL", "VISION"] }] }
  ]
});

test("accepts and freezes a valid hardware snapshot", () => {
  const result = validateHardwareSnapshot(sample());
  assert.equal(result.ok, true);
  assert.equal(Object.isFrozen(result.snapshot), true);
  assert.equal(Object.isFrozen(result.snapshot.devices), true);
});

test("rejects unknown fields, unsupported versions and duplicate device IDs", () => {
  const unknown = sample(); unknown.rootAccess = true;
  assert.equal(validateHardwareSnapshot(unknown).reason, "SNAPSHOT_UNKNOWN_FIELD");
  const badVersion = sample(); badVersion.schemaVersion = "99";
  assert.equal(validateHardwareSnapshot(badVersion).reason, "SCHEMA_VERSION_UNSUPPORTED");
  const duplicate = sample(); duplicate.devices.push({ ...duplicate.devices[0] });
  assert.equal(validateHardwareSnapshot(duplicate).reason, "DEVICE_ID_DUPLICATE");
});

test("prefers an advertised accelerator for prefill without claiming execution", () => {
  const snapshot = validateHardwareSnapshot(sample()).snapshot;
  const result = proposeComputeRoute({ snapshot, stage: "PREFILL", allowedBackends: ["CPU", "GPU", "NPU"] });
  assert.equal(result.ok, true);
  assert.equal(result.proposal.target, "NPU");
  assert.equal(result.proposal.executionStarted, false);
  assert.equal(result.proposal.policyEvaluationRequired, true);
});

test("decode route uses stage-aware preference", () => {
  const snapshot = validateHardwareSnapshot(sample()).snapshot;
  const result = proposeComputeRoute({ snapshot, stage: "DECODE", allowedBackends: ["CPU", "GPU", "NPU"] });
  assert.equal(result.proposal.target, "GPU");
});

test("remote route requires explicit allowlist and is blocked by local-only mode", () => {
  const snapshot = validateHardwareSnapshot(sample()).snapshot;
  const noDevices = Object.freeze({ ...snapshot, devices: Object.freeze([]) });
  const remote = proposeComputeRoute({ snapshot: noDevices, stage: "AUDIO", allowedBackends: ["CPU", "REMOTE"] });
  assert.equal(remote.proposal.target, "REMOTE");
  assert.equal(remote.proposal.userDataTransferApprovalRequired, true);
  const localOnly = proposeComputeRoute({ snapshot: noDevices, stage: "AUDIO", allowedBackends: ["CPU", "REMOTE"], requireLocal: true });
  assert.equal(localOnly.proposal.state, "BLOCKED");
});

test("distinguishes configured, discovered and executed states", () => {
  assert.equal(classifyRuntimeState({}), "NOT_CONFIGURED");
  assert.equal(classifyRuntimeState({ adapterConfigured: true }), "CONFIGURED_NOT_DISCOVERED");
  assert.equal(classifyRuntimeState({ adapterConfigured: true, snapshot: validateHardwareSnapshot(sample()).snapshot }), "DISCOVERED_NOT_EXECUTED");
});

test("rejects malformed route inputs", () => {
  assert.equal(proposeComputeRoute({ stage: "DECODE", allowedBackends: ["CPU"] }).reason, "SNAPSHOT_REQUIRED");
  const snapshot = validateHardwareSnapshot(sample()).snapshot;
  assert.equal(proposeComputeRoute({ snapshot, stage: "UNKNOWN", allowedBackends: ["CPU"] }).reason, "INFERENCE_STAGE_INVALID");
  assert.equal(proposeComputeRoute({ snapshot, stage: "DECODE", allowedBackends: ["ROOT"] }).reason, "BACKEND_ALLOWLIST_INVALID");
});

test("revalidates a route snapshot and rejects a forged or malformed snapshot", () => {
  const forged = { ...sample(), untrustedField: true };
  const result = proposeComputeRoute({
    snapshot: forged,
    stage: "PREFILL",
    allowedBackends: ["CPU", "GPU"],
  });
  assert.equal(result.ok, false);
  assert.equal(result.reason, "SNAPSHOT_INVALID:SNAPSHOT_UNKNOWN_FIELD");
});


const strictInput=()=>{
 const snapshot=sample();
 for(const device of snapshot.devices){
  device.memoryBytes=device.kind==="GPU"?8192:4096;
  for(const backend of device.backends)backend.precisions=["fp16"];
 }
 return {snapshot,now:snapshot.observedAt+1,
  model:{modelId:"test-model",stage:"PREFILL",precision:"fp16",minimumMemoryBytes:4096,
   allowedProviders:["ONNXRuntime-CPU","Vulkan","OpenVINO"]},
  budget:{maxMemoryBytes:8192,allowedBackends:["CPU","GPU","NPU"]}};
};
test("GENOME model route selects available compatible local GPU but never grants execution",()=>{
 const r=proposeModelRoute(strictInput()).proposal;
 assert.equal(r.target,"GPU");
 assert.equal(r.admission,"DENY");
 assert.equal(r.executionStarted,false);
 assert.equal(r.resourceReservationRequired,true);
 assert.equal(r.freeMemoryCheckRequired,true);
});
test("GENOME model route blocks stale or future observations",()=>{
 const x=strictInput();
 for(const now of [x.snapshot.observedAt+60001,x.snapshot.observedAt-1])
  assert.equal(proposeModelRoute({...x,now}).proposal.reason,"MODEL_ROUTE_STALE");
});
test("GENOME model route refuses remote fallback and insufficient resource grant",()=>{
 const x=strictInput();
 for(const budget of [{...x.budget,maxMemoryBytes:2048},{...x.budget,allowedBackends:["REMOTE"]}])
  assert.equal(proposeModelRoute({...x,budget}).proposal.reason,"MODEL_ROUTE_BUDGET");
});
test("GENOME model route excludes unknown or insufficient memory, precision and providers",()=>{
 const x=strictInput();
 for(const model of [{...x.model,minimumMemoryBytes:8193},{...x.model,precision:"fp64"},
  {...x.model,allowedProviders:["unavailable"]}]){
  const budget={...x.budget,maxMemoryBytes:16384};
  assert.equal(proposeModelRoute({...x,model,budget}).proposal.reason,"MODEL_ROUTE_NO_ELIGIBLE_BACKEND");
 }
 for(const d of x.snapshot.devices)delete d.memoryBytes;
 assert.equal(proposeModelRoute(x).proposal.reason,"MODEL_ROUTE_NO_ELIGIBLE_BACKEND");
});
test("GENOME model route requires explicit stage support and rejects detected-only backends",()=>{
 const x=strictInput();
 for(const d of x.snapshot.devices)for(const b of d.backends)b.stages=[];
 assert.equal(proposeModelRoute(x).proposal.state,"BLOCKED");
 const y=strictInput();
 for(const d of y.snapshot.devices)for(const b of d.backends)b.state="DETECTED";
 assert.equal(proposeModelRoute(y).proposal.state,"BLOCKED");
 console.log("GENOME_HARDWARE_MODEL_ROUTE_CONFIRMED");
});
