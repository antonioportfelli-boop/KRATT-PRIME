// Synthetic local receipts benchmark. Uses temporary disk, not a shared journal.
import {mkdtemp, rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {performance} from "node:perf_hooks";
import {PrimeStore} from "../packages/kratt-core/src/prime-store.mjs";
import {createOmegaLocalRuntime} from "../packages/kratt-orchestrator/src/omega/local-runtime.mjs";
import {OMEGA_REQUEST_SCHEMA, RATE_CAPABILITY} from "../packages/kratt-orchestrator/src/omega/contract-rate.mjs";
const dir = await mkdtemp(join(tmpdir(),"omega-benchmark-"));
const count = 50;
try {
  const runtime = createOmegaLocalRuntime({store:new PrimeStore({path:join(dir,"result.jsonl")}),
    localMode:true,computeUnits:1});
  const requests = Array.from({length:count},(_,i)=>({schema:OMEGA_REQUEST_SCHEMA,taskId:`benchmark-${i}`,
    capabilityId:RATE_CAPABILITY,input:{quantity:3*(i+1),duration:3}}));
  async function measure(status) {
    const samples = [];
    for (const req of requests) {
      const start = performance.now();
      const outcome = await runtime.process(req);
      samples.push(performance.now()-start);
      if (outcome.status !== status || outcome.receipt.result.rate !== 1+Number(req.taskId.split("-")[1]))
        throw new Error("BENCHMARK_RESULT_INVALID");
    }
    samples.sort((a,b)=>a-b);
    return {samples:count,medianMs:(samples[24]+samples[25])/2,p95Ms:samples[47]};
  }
  console.log(JSON.stringify({schema:"omega-local-benchmark/v1",node:process.version,system:process.platform,
    architecture:process.arch,workload:"50 tasks in one new private temporary PrimeStore journal",
    synthetic:true,productionClaim:false,record:await measure("RECORDED"),replay:await measure("REPLAYED")},null,2));
} finally { await rm(dir,{recursive:true,force:true}); }
