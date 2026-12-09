import { createPostgresOmegaJournal } from "../../../kratt-core/src/postgres-omega-journal.mjs";
import { createOmegaPhase2Runtime } from "./phase2-runtime.mjs";

/** Host-owned, isolated PostgreSQL composition. No connection, provision or
 * provider setup from request data. The caller owns the pool lifecycle. */
export function createOmegaPhase2PostgresRuntime({pool,accountId,enabled=false,authority,
  capacityUnits,sourceCommit,now}={}) {
  return createOmegaPhase2Runtime({
    store:createPostgresOmegaJournal({pool,journalId:accountId}),accountId,
    authority,capacityUnits,sourceCommit,now,enabled
  });
}
