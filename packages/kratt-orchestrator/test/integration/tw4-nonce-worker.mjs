import { poolFor } from './inference-fixture.mjs';
import { createTrustStore } from '../../../kratt-core/src/sovereign-cia-trust.mjs';
import { createPostgresNonceLedger } from '../../../kratt-core/src/sovereign-nonce-ledger.mjs';

process.once('message',async ({schema,snapshot,tenant,rootSourceSha,nonce,attempt})=>{
  const pool = poolFor(schema);
  try {
    const trust = createTrustStore(snapshot,{minimumRevision:4});
    const ledger = createPostgresNonceLedger({pool,trust,tenant,rootSourceSha});
    const {status} = await ledger.consume(nonce,attempt);
    process.send(status);
  } finally {
    await pool.end();
    process.disconnect();
  }
});
