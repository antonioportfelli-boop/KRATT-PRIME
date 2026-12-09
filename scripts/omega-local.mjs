#!/usr/bin/env node
import {lstat} from "node:fs/promises";
import {readBoundedOmegaJson} from "./lib/omega-json.mjs";
import {resolve} from "node:path";
import {PrimeStore} from "../packages/kratt-core/src/prime-store.mjs";
import {createOmegaLocalRuntime, inspectOmegaReceipt} from "../packages/kratt-orchestrator/src/omega/local-runtime.mjs";
import {renderOmegaAuditView} from "../packages/kratt-orchestrator/src/omega/audit-view.mjs";

const MAX_JOURNAL_BYTES = 4 * 1024 * 1024;

async function boundedJournal(path) {
  try {
    const meta = await lstat(path);
    if (!meta.isFile() || meta.size > MAX_JOURNAL_BYTES) throw Error("INVALID_JOURNAL_FILE");
  } catch (e) { if (e.code !== "ENOENT") throw e; }
}

async function main(args) {
  const inspection = args.length === 3 && ["--inspect","--inspect-html"].includes(args[0]);
  const execution = args.length === 4 && args[0] === "--allow-local-computation" &&
    /^(?:[0-9]|[12][0-9]|3[012])$/.test(args[1]);
  if (!inspection && !execution) {
    console.error("Usage: node scripts/omega-local.mjs (--allow-local-computation UNITS | --inspect | --inspect-html) REQUEST.json PRIVATE_JOURNAL.jsonl");
    return 2;
  }
  const [requestFile, journal] = args.slice(inspection ? 1 : 2).map(x => resolve(x));
  if (requestFile === journal) return 2;
  try {
    await boundedJournal(journal);
    const request = await readBoundedOmegaJson(requestFile);
    const store = new PrimeStore({path:journal});
    const outcome = inspection ? await inspectOmegaReceipt(store, request) :
      await createOmegaLocalRuntime({store, localMode:true, computeUnits:Number(args[1])}).process(request);
    console.log(args[0] === "--inspect-html" ? renderOmegaAuditView(outcome) : JSON.stringify(outcome));
    return ["RECORDED","REPLAYED","VERIFIED_LOCAL_RECORD"].includes(outcome.status) ? 0 : 1;
  } catch {
    // Do not echo paths, JSON, exception details or environment variables.
    console.error("OMEGA_LOCAL_INPUT_OR_JOURNAL_REJECTED");
    return 2;
  }
}
process.exitCode = await main(process.argv.slice(2));
