import { randomUUID } from "node:crypto";

const JOURNAL = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,95}(?![\s\S])/;
const TOKEN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}(?![\s\S])/;
const within = (value,min,max) => Number.isInteger(value) && value>=min && value<=max;
const stop = code => {throw Error(code);};

/** Only a fixed, local PostgreSQL inbox. No remote calls, external side
 * effects or automatic retries. A failed query is unknown, not a negative
 * acknowledgement: inspect persisted state or allow the claim to expire. */
export function createPostgresOmegaDelivery({pool,journalId,enabled=false}={}) {
  if (typeof pool?.query!=="function" || typeof journalId!=="string" || !JOURNAL.test(journalId) ||
      typeof enabled!=="boolean") stop("OMEGA_DELIVERY_HOST_CONFIG");
  async function invoke(operation, ...args) {
    if (!enabled) stop("OMEGA_DELIVERY_DISABLED");
    try {
      const result=await pool.query({
        text:`SELECT omega_delivery_${operation}(${[journalId,...args].map((_,i)=>`$${i+1}`).join(",")}) AS result`,
        values:[journalId,...args],
      });
      return result.rows[0].result;
    } catch(error) {
      if (error?.code==="42501") stop("OMEGA_DELIVERY_DENIED");
      throw Error("OMEGA_DELIVERY_OPERATION_UNCERTAIN",{cause:error});
    }
  }
  const tokenOp=(operation,token)=>{
    if (typeof token!=="string" || !TOKEN.test(token)) stop("OMEGA_DELIVERY_TOKEN");
    return invoke(operation,token);
  };
  return Object.freeze({
    async claim({leaseMs=1000}={}) {
      if (!within(leaseMs,100,60000)) stop("OMEGA_DELIVERY_LEASE");
      const token=randomUUID();
      const row=await invoke("claim",token,leaseMs);
      return row===null?null:Object.freeze({...row,token});
    },
    async consume(token) {return tokenOp("consume",token);},
    async acknowledge(token) {return tokenOp("ack",token);},
    async retry(token) {return tokenOp("retry",token);},
    async inspect({limit=50,afterSequence=0}={}) {
      if (!within(limit,1,100) || !within(afterSequence,0,2147483647)) stop("OMEGA_DELIVERY_PAGE");
      return Object.freeze((await invoke("inspect",limit,afterSequence)).map(Object.freeze));
    },
  });
}
