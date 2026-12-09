#!/usr/bin/env node
import {open, lstat} from "node:fs/promises";
import {constants} from "node:fs";
import {resolve} from "node:path";
import {PrimeStore} from "../packages/kratt-core/src/prime-store.mjs";
import {createOmegaLocalRuntime, inspectOmegaReceipt} from "../packages/kratt-orchestrator/src/omega/local-runtime.mjs";
import {renderOmegaAuditView} from "../packages/kratt-orchestrator/src/omega/audit-view.mjs";

const MAX_REQUEST_BYTES = 2048;
const MAX_JOURNAL_BYTES = 4 * 1024 * 1024;

async function requestFrom(filename) {
  const handle = await open(filename, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) |
    (constants.O_NONBLOCK ?? 0));
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size < 2 || info.size > MAX_REQUEST_BYTES)
      throw Error("INVALID_REQUEST_FILE");
    const bytes = Buffer.alloc(MAX_REQUEST_BYTES + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const {bytesRead} = await handle.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset !== info.size || offset > MAX_REQUEST_BYTES) throw Error("INVALID_REQUEST_FILE");
    const text = new TextDecoder("utf-8", {fatal:true}).decode(bytes.subarray(0, offset));
    const parsed = JSON.parse(text);
    // JSON.parse accepts repeated keys. Check the original key tokens after
    // syntax validation so escaped key spellings cannot silently overwrite data.
    const tokens = text.match(/"(?:[^"\\]|\\.)*"|[{}\[\]:]/gs) ?? [];
    const scopes = [];
    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i];
      if (token === "{") scopes.push(new Set());
      else if (token === "[") scopes.push(null);
      else if (token === "}" || token === "]") scopes.pop();
      else if (token.startsWith('"') && tokens[i + 1] === ":") {
        const key = JSON.parse(token);
        const scope = scopes.at(-1);
        if (!scope || scope.has(key)) throw Error("DUPLICATE_JSON_KEY");
        scope.add(key);
      }
    }
    return parsed;
  } finally { await handle.close(); }
}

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
    const request = await requestFrom(requestFile);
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
