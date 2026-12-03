import test from "node:test";
import assert from "node:assert/strict";
import { createMotlemineEngine } from "../src/motlemine-engine.mjs";
import { KRATT_SCHEMA_VERSION } from "../src/contracts.mjs";
const at="2026-11-18T16:00:00.000Z";
const ev=(id,source,result="VERIFIED")=>({schema_version:KRATT_SCHEMA_VERSION,evidence_id:id,subject:"subject-01",
 claim_type:"TESTS_PASSED",source:{source_type:"github",source_id:source,revision:null},observed_at:at,
 verification_method:"signed-attestation",result,artifact_digest:null,metadata:{}});
const claim=(id,assessments,depends_on=[])=>({claim_id:id,statement:"Build is reproducible",depends_on,assessments});
const a=(evidence_id,stance="SUPPORTS")=>({evidence_id,stance,rationale_code:"independent-check"});
const engine=createMotlemineEngine({verifyEvidence:e=>e.source.source_type==="github",minIndependentSources:2});
test("two distinct trusted sources support a claim without treating the report as authorization",()=>{
 const r=engine.analyze({analysis_id:"analysis-01",evidence:[ev("e1","run1"),ev("e2","run2")],
  claims:[claim("claim-01",[a("e1"),a("e2")])]});
 assert.equal(r.status,"READY_FOR_REVIEW");assert.equal(r.claims[0].status,"SUPPORTED");
 assert.equal(r.policy_authority,false);assert.match(r.report_digest,/^sha256:/);
});
test("duplicate evidence from one source does not count as independent corroboration",()=>{
 const r=engine.analyze({analysis_id:"analysis-02",evidence:[ev("e1","same-run"),ev("e2","same-run")],
  claims:[claim("claim-01",[a("e1"),a("e2")])]});
 assert.equal(r.claims[0].status,"INSUFFICIENT_EVIDENCE");
 assert.equal(r.claims[0].independent_support_sources,1);
});
test("contradictory independently verified sources force review",()=>{
 const r=engine.analyze({analysis_id:"analysis-03",evidence:[ev("e1","run1"),ev("e2","run2")],
  claims:[claim("claim-01",[a("e1","SUPPORTS"),a("e2","REFUTES")])]});
 assert.equal(r.status,"REVIEW_REQUIRED");assert.equal(r.claims[0].status,"CONFLICTED");
 assert.equal(r.claims[0].reason,"INDEPENDENT_CONTRADICTION");
});
test("unverified evidence is excluded from support",()=>{
 const r=engine.analyze({analysis_id:"analysis-04",evidence:[ev("e1","run1","UNAVAILABLE")],
  claims:[claim("claim-01",[a("e1")])]});
 assert.equal(r.claims[0].status,"INSUFFICIENT_EVIDENCE");
 assert.deepEqual(r.claims[0].rejected_or_unverified_evidence_ids,["e1"]);
});
test("dependency cycles are blocked without recursing forever",()=>{
 const r=engine.analyze({analysis_id:"analysis-05",evidence:[],
  claims:[claim("claim-a",[],["claim-b"]),claim("claim-b",[],["claim-a"])]});
 assert.equal(r.status,"REVIEW_REQUIRED");
 assert.equal(r.claims.every(c=>c.status==="BLOCKED"&&c.reason==="DEPENDENCY_CYCLE"),true);
});
test("unknown evidence references and duplicate evidence records fail input validation",()=>{
 const missing=engine.analyze({analysis_id:"analysis-06",evidence:[],claims:[claim("claim-01",[a("missing")])]});
 assert.equal(missing.reason,"ASSESSMENT_EVIDENCE_NOT_FOUND");
 const duplicate=engine.analyze({analysis_id:"analysis-07",evidence:[ev("e1","run1"),ev("e1","run2")],
  claims:[claim("claim-01",[])]});
 assert.equal(duplicate.reason,"EVIDENCE_INVALID_OR_DUPLICATE");
});

test("an acyclic dependent of a cycle is blocked but is not mislabeled as cyclic",()=>{
 const r=engine.analyze({analysis_id:"analysis-cycle-parent",evidence:[],claims:[
  claim("root",[],["cycle-a"]),
  claim("cycle-a",[],["cycle-b"]),
  claim("cycle-b",[],["cycle-a"]),
 ]});
 const byId=new Map(r.claims.map(row=>[row.claim_id,row]));
 assert.equal(byId.get("cycle-a").reason,"DEPENDENCY_CYCLE");
 assert.equal(byId.get("cycle-b").reason,"DEPENDENCY_CYCLE");
 assert.equal(byId.get("root").status,"BLOCKED");
 assert.equal(byId.get("root").reason,"DEPENDENCY_NOT_SUPPORTED");
});
test("analysis envelope rejects unknown top-level fields",()=>{
 const r=engine.analyze({analysis_id:"analysis-extra",evidence:[],claims:[claim("claim-01",[])],extra:true});
 assert.equal(r.status,"INPUT_INVALID");
 assert.equal(r.reason,"ANALYSIS_ENVELOPE_INVALID");
});
test("trusted evidence is deeply frozen before verifier inspection",()=>{
 const seen=[];
 const immutableEngine=createMotlemineEngine({verifyEvidence:e=>{
  seen.push(Object.isFrozen(e)&&Object.isFrozen(e.source)&&Object.isFrozen(e.metadata));
  return true;
 },minIndependentSources:1});
 const r=immutableEngine.analyze({analysis_id:"analysis-frozen",evidence:[ev("e1","run1")],
  claims:[claim("claim-01",[a("e1")])]});
 assert.deepEqual(seen,[true]);
 assert.equal(r.claims[0].status,"SUPPORTED");
});
test("report digest and claim order are stable when set-like input order changes",()=>{
 const evidence=[ev("e1","run1"),ev("e2","run2")];
 const claims=[
  claim("claim-b",[a("e1"),a("e2")]),
  claim("claim-a",[a("e1"),a("e2")]),
  claim("claim-parent",[],["claim-a","claim-b"]),
 ];
 const first=engine.analyze({analysis_id:"analysis-stable",evidence,claims});
 const second=engine.analyze({analysis_id:"analysis-stable",evidence:[...evidence].reverse(),
  claims:[...claims].reverse().map(row=>row.claim_id==="claim-parent"
   ?{...row,depends_on:[...row.depends_on].reverse()}:row)});
 assert.deepEqual(first.claims.map(row=>row.claim_id),["claim-a","claim-b","claim-parent"]);
 assert.equal(first.report_digest,second.report_digest);
});

test("sealed report structure cannot be mutated after digest creation",()=>{
 const r=engine.analyze({analysis_id:"analysis-sealed",evidence:[ev("e1","run1"),ev("e2","run2")],
  claims:[claim("claim-01",[a("e1"),a("e2")])]});
 assert.equal(Object.isFrozen(r),true);
 assert.equal(Object.isFrozen(r.thresholds),true);
 assert.equal(Object.isFrozen(r.counts),true);
 assert.equal(Object.isFrozen(r.claims),true);
 assert.equal(Object.isFrozen(r.claims[0]),true);
 assert.equal(Object.isFrozen(r.claims[0].support_evidence_ids),true);
});

test("a self-referential claim is the only member of its cycle",()=>{
 const r=engine.analyze({analysis_id:"analysis-self-cycle",evidence:[],claims:[
  claim("self",[],["self"]),
  claim("dependent",[],["self"]),
 ]});
 const byId=new Map(r.claims.map(row=>[row.claim_id,row]));
 assert.equal(byId.get("self").reason,"DEPENDENCY_CYCLE");
 assert.equal(byId.get("dependent").reason,"DEPENDENCY_NOT_SUPPORTED");
});
test("multiple independent cycles mark only their actual members",()=>{
 const r=engine.analyze({analysis_id:"analysis-two-cycles",evidence:[],claims:[
  claim("a",[],["b"]),claim("b",[],["a"]),
  claim("c",[],["d"]),claim("d",[],["c"]),
  claim("outside",[],["a","c"]),
 ]});
 const byId=new Map(r.claims.map(row=>[row.claim_id,row]));
 for(const id of ["a","b","c","d"])assert.equal(byId.get(id).reason,"DEPENDENCY_CYCLE");
 assert.equal(byId.get("outside").reason,"DEPENDENCY_NOT_SUPPORTED");
});
test("multiple acyclic dependents of one cycle remain unsupported, not cyclic",()=>{
 const r=engine.analyze({analysis_id:"analysis-cycle-fanout",evidence:[],claims:[
  claim("cycle-a",[],["cycle-b"]),claim("cycle-b",[],["cycle-a"]),
  claim("dependent-a",[],["cycle-a"]),claim("dependent-b",[],["cycle-b"]),
 ]});
 const byId=new Map(r.claims.map(row=>[row.claim_id,row]));
 assert.equal(byId.get("dependent-a").reason,"DEPENDENCY_NOT_SUPPORTED");
 assert.equal(byId.get("dependent-b").reason,"DEPENDENCY_NOT_SUPPORTED");
});
test("maximum permitted acyclic dependency chain is bounded and not classified as a cycle",()=>{
 const claims=Array.from({length:128},(_,index)=>
  claim("node-"+String(index).padStart(3,"0"),[],index===127?[]:["node-"+String(index+1).padStart(3,"0")]));
 const bounded=createMotlemineEngine({verifyEvidence:()=>true,maxClaims:128});
 const r=bounded.analyze({analysis_id:"analysis-long-chain",evidence:[],claims});
 assert.equal(r.claims.length,128);
 assert.equal(r.claims.every(row=>row.reason!=="DEPENDENCY_CYCLE"),true);
 assert.equal(r.claims[0].reason,"DEPENDENCY_NOT_SUPPORTED");
 assert.equal(r.claims[127].reason,"INDEPENDENT_SOURCE_THRESHOLD_NOT_MET");
});
test("claim count above configured graph bound is rejected",()=>{
 const bounded=createMotlemineEngine({verifyEvidence:()=>true,maxClaims:2});
 const r=bounded.analyze({analysis_id:"analysis-too-large",evidence:[],claims:[
  claim("a",[]),claim("b",[]),claim("c",[]),
 ]});
 assert.deepEqual(r,{status:"INPUT_INVALID",reason:"ANALYSIS_ENVELOPE_INVALID"});
});
test("unknown dependency identifiers fail validation",()=>{
 const r=engine.analyze({analysis_id:"analysis-missing-dependency",evidence:[],claims:[
  claim("root",[],["missing"]),
 ]});
 assert.deepEqual(r,{status:"INPUT_INVALID",reason:"CLAIM_DEPENDENCY_NOT_FOUND"});
});
test("trusted verifier exceptions fail closed without promoting evidence",()=>{
 const rejecting=createMotlemineEngine({verifyEvidence:()=>{throw new Error("private verifier detail");},minIndependentSources:1});
 const r=rejecting.analyze({analysis_id:"analysis-verifier-error",evidence:[ev("e1","run1")],
  claims:[claim("claim-01",[a("e1")])]});
 assert.equal(r.claims[0].status,"INSUFFICIENT_EVIDENCE");
 assert.deepEqual(r.verified_evidence_ids,[]);
 assert.deepEqual(r.claims[0].rejected_or_unverified_evidence_ids,["e1"]);
});
test("shared supported dependencies do not create false cycles",()=>{
 const shared=createMotlemineEngine({verifyEvidence:e=>e.source.source_type==="github",minIndependentSources:2});
 const r=shared.analyze({analysis_id:"analysis-shared-dependency",evidence:[
  ev("base-1","base-run-1"),ev("base-2","base-run-2"),
  ev("left-1","left-run-1"),ev("left-2","left-run-2"),
  ev("right-1","right-run-1"),ev("right-2","right-run-2"),
 ],claims:[
  claim("shared",[a("base-1"),a("base-2")]),
  claim("left",[a("left-1"),a("left-2")],["shared"]),
  claim("right",[a("right-1"),a("right-2")],["shared"]),
 ]});
 assert.equal(r.claims.every(row=>row.status==="SUPPORTED"),true);
 assert.equal(r.claims.some(row=>row.reason==="DEPENDENCY_CYCLE"),false);
});

test("source independence uses an unambiguous source-type and source-id tuple",()=>{
 const tupleEngine=createMotlemineEngine({verifyEvidence:()=>true,minIndependentSources:2});
 const evidence=[
  {...ev("e1","unused-1"),source:{source_type:"alpha:beta",source_id:"gamma",revision:null}},
  {...ev("e2","unused-2"),source:{source_type:"alpha",source_id:"beta:gamma",revision:null}},
 ];
 const r=tupleEngine.analyze({analysis_id:"analysis-source-tuple",evidence,
  claims:[claim("claim-01",[a("e1"),a("e2")])]});
 assert.equal(r.claims[0].independent_support_sources,2);
 assert.equal(r.claims[0].status,"SUPPORTED");
});

test("verifier cannot mutate validated evidence source or metadata",()=>{
 let inspectedSourceId;
 const guarded=createMotlemineEngine({verifyEvidence:e=>{
  assert.throws(()=>{e.source.source_id="mutated-source";},TypeError);
  assert.throws(()=>{e.metadata.injected="mutated";},TypeError);
  inspectedSourceId=e.source.source_id;
  return true;
 },minIndependentSources:1});
 const input=ev("e1","run1");
 const r=guarded.analyze({analysis_id:"analysis-verifier-immutable",evidence:[input],
  claims:[claim("claim-01",[a("e1")])]});
 assert.equal(inspectedSourceId,"run1");
 assert.equal(input.source.source_id,"run1");
 assert.equal(r.claims[0].status,"SUPPORTED");
});

