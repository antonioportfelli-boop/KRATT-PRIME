import { poolFor } from './inference-fixture.mjs';
import { hostFor } from './candidate-fixture.mjs';
import { createCandidateAdmission } from '../../src/omega/candidate-admission.mjs';

process.once('message',async ({schema,data,candidate,nonce,approval,mode})=>{
  const pool = poolFor(schema);
  const api = createCandidateAdmission(hostFor(data,pool));
  try {
    if (mode === 'recover') {
      process.send(await api.recover(nonce,approval));
    } else {
      const connect = pool.connect.bind(pool);
      pool.connect = async () => {
        const c = await connect(), query = c.query.bind(c);
        c.query = async (sql,...args) => {
          if (mode === 'before' && sql === 'COMMIT') process.exit(71);
          const result = await query(sql,...args);
          if (mode === 'after' && sql === 'COMMIT') process.exit(72);
          return result;
        };
        return c;
      };
      process.send(await api.admit(candidate,nonce,approval));
    }
  } finally { await pool.end(); }
});
