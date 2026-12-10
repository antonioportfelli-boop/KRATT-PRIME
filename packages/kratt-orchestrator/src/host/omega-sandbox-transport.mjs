import { createServer } from "node:http";
import { timingSafeEqual } from "node:crypto";
import { canonicalizeRequest } from "../../../kratt-core/src/canonical-request.mjs";
import { prepareOmegaPhase2Task } from "../omega/phase2-runtime.mjs";
import { createGovernedPhase2Gateway } from "./governed-provider-gateway.mjs";

const MAX=65536;
const PATHS=new Map([["/omega/submit","submit"],["/omega/status","status"],
  ["/omega/receipt","receipt"],["/omega/reconcile","reconcile"],["/omega/attest","attest"],
  ["/omega/archive","archive"],["/omega/archive/read","readArchive"]]);
const boundary={externalDispatchAllowed:false,financialOperationsAllowed:false,releaseAuthorized:false};
function tokenMatches(value,token) {
  if(typeof value!=="string")return false;
  const a=Buffer.from(value),b=Buffer.from("Bearer "+token);
  return a.length===b.length&&timingSafeEqual(a,b);
}
function response(res,code,value) {
  if(res.destroyed||res.writableEnded)return;
  const body=JSON.stringify({...value,...boundary});
  res.writeHead(code,{"content-type":"application/json; charset=utf-8","cache-control":"no-store",
    "x-content-type-options":"nosniff","connection":"close"});
  res.end(body);
}
async function read(req) {
  const chunks=[];let size=0;
  for await(const chunk of req) {
    size+=chunk.length;
    if(size>MAX)throw Error("TRANSPORT_BODY_LIMIT");
    chunks.push(chunk);
  }
  const raw=new TextDecoder("utf-8",{fatal:true}).decode(Buffer.concat(chunks));
  const parsed=JSON.parse(raw);
  // Canonical wire rules also reject duplicate keys and ambiguous encodings.
  if(canonicalizeRequest(parsed,{maxBytes:MAX}).text!==raw)throw Error("TRANSPORT_CANONICAL");
  return parsed;
}

/** Explicit loopback sandbox server. The host owns the bearer secret, local
 * signed-grant verifier, journal and archive. Never listens on a public IP.
 * No provider calls, automatic retries, or implicit grant generation. */
export function createOmegaSandboxTransport({gatewayOptions,archive,transportToken,enabled=false}={}) {
  if(typeof enabled!=="boolean"||typeof transportToken!=="string"||
    !/^[A-Za-z0-9_-]{43,128}$/.test(transportToken)||
    (archive!==undefined&&(!archive||typeof archive.append!=="function"||typeof archive.read!=="function")))
    throw Error("TRANSPORT_HOST_CONFIG");
  const gateway=createGovernedPhase2Gateway({...gatewayOptions,enabled:enabled&&gatewayOptions?.enabled===true});
  let active=0;
  const server=createServer({requestTimeout:5000,headersTimeout:3000,maxHeaderSize:8192},async(req,res)=>{
    if(!enabled||req.socket.remoteAddress!=="127.0.0.1"||
      !tokenMatches(req.headers.authorization,transportToken)) {
      response(res,403,{status:"DENIED",reason:"TRANSPORT_AUTHORITY"});return;
    }
    const method=PATHS.get(req.url);
    if(req.method!=="POST"||!method||req.headers["content-type"]!=="application/json") {
      response(res,400,{status:"DENIED",reason:"TRANSPORT_ROUTE"});return;
    }
    if(active>=8){response(res,429,{status:"BLOCKED",reason:"TRANSPORT_BACKPRESSURE"});return;}
    active++;
    try {
      const request=await read(req);
      let result;
      if(method==="archive"||method==="readArchive") {
        if(!archive){response(res,403,{status:"DENIED",reason:"ARCHIVE_DISABLED"});return;}
        // Obtain a fresh signed admission check and verified receipt from the
        // existing kernel, even on reads. Caller cannot supply an archive pin.
        const record=await gateway.receipt(request);
        if(record.status!=="VERIFIED_LOCAL_RECORD"){response(res,403,record);return;}
        const task=prepareOmegaPhase2Task(request.task);
        const expected={taskId:task.taskId,requestDigest:task.requestDigest,sourceCommit:record.receipt.sourceCommit};
        if(method==="archive") {
          const proof=await gateway.attest(request);
          if(proof.status!=="SIGNED_LOCAL_ATTESTATION"){response(res,403,proof);return;}
          result=await archive.append(proof.bundle,expected);
        }else result=await archive.read(expected);
      }else result=await gateway[method](request);
      response(res,result.status==="DENIED"?403:result.status==="BLOCKED"?409:200,result);
    }catch{response(res,400,{status:"DENIED",reason:"TRANSPORT_INVALID_REQUEST"});}
    finally{active--;}
  });
  server.maxConnections=16;
  // Do not expose the raw server to callers; only a pinned loopback listener.
  return Object.freeze({
    listen(port=0){
      if(!enabled||!Number.isInteger(port)||port<0||port>65535)return Promise.reject(Error("TRANSPORT_LISTEN_DENIED"));
      return new Promise((resolve,reject)=>{
        const failed=e=>{server.off("listening",ready);reject(e);};
        const ready=()=>{server.off("error",failed);resolve("http://127.0.0.1:"+server.address().port);};
        server.once("error",failed);server.once("listening",ready);server.listen(port,"127.0.0.1");
      });
    },
    close(){return new Promise((resolve,reject)=>server.close(e=>e?reject(e):resolve()));}
  });
}
