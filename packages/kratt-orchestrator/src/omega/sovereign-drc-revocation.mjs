import {lockGrant} from './w03-grant-fence.mjs';

export async function readDrcRevocation(db,accountId,grantDigest){
 const r=await db.query('SELECT 1 FROM drc_grant_revocation WHERE account_id=$1 AND grant_digest=$2',[accountId,grantDigest]);
 if(r.rowCount!==0&&r.rowCount!==1)throw Error('DRC_REVOCATION_UNKNOWN');
 return r.rowCount===1;
}

export async function persistDrcRevocation({pool,accountId,grantDigest,statement,verify}){
 const db=await pool.connect();let uncertain=false;
 try{
  await db.query('BEGIN ISOLATION LEVEL READ COMMITTED');
  await db.query("SET LOCAL lock_timeout = '2s'");
  await db.query("SET LOCAL statement_timeout = '5s'");
  await db.query('SET LOCAL synchronous_commit = on');
  await lockGrant(db,accountId,grantDigest);
  if(verify()!==true)throw Error('DRC_REVOCATION_UNVERIFIED');
  await db.query('INSERT INTO drc_grant_revocation(account_id,grant_digest,statement) VALUES($1,$2,$3::jsonb) ON CONFLICT DO NOTHING',
   [accountId,grantDigest,JSON.stringify(statement)]);
  if((await db.query('COMMIT')).command!=='COMMIT')throw Error('DRC_REVOCATION_COMMIT');
 }catch(e){uncertain=true;await db.query('ROLLBACK').catch(()=>{});throw e;}
 finally{db.release(uncertain);}
}
