import { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { journalFor } from '../../src/omega/relativity/ledger.mjs';

// Provision only in a disposable schema created by the DRC integration test.
// Reuse the actual OMEGA role binding and fence migration. Two readers and
// the transport login have narrower, per-tenant SELECT or delivery policies.
export async function provision(pool,schema,tenant,account,cleanup){
  assert.match(schema,/^test_[a-f0-9]{32}$/);
  assert.equal(tenant,'ci-drc');
  assert.equal(account,'sandbox-ci-drc');
  const base=new URL(process.env.KRATT_INFERENCE_TEST_DATABASE_URL);
  assert.equal(base.hostname,'127.0.0.1');
  assert.equal(base.pathname,'/kratt_inference_test');
  await pool.query(await readFile(new URL('../../../kratt-core/migrations/0007_omega_role_isolation.sql',import.meta.url),'utf8'));
  const journal=journalFor(tenant),other=journalFor('other');
  await pool.query('INSERT INTO omega_journal_heads(journal_id,lease_required) VALUES($1,true),($2,true)',[journal,other]);
  const urls={};
  async function login(label){
    const role='rg_'+label+'_'+randomUUID().replaceAll('-','');
    const password=randomUUID(),url=new URL(base);
    await pool.query('CREATE ROLE '+role+" LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS PASSWORD '"+password+"'");
    cleanup.push(role);
    url.username=role;url.password=password;urls[label]=url.href;
    await pool.query('GRANT USAGE ON SCHEMA '+schema+' TO '+role);
    return role;
  }
  for(const [name,target,kind] of [['compute',account,'writer'],['fence',account,'lease'],
    ['audit',journal,'writer'],['guard',journal,'lease'],['other',other,'writer']]){
    await pool.query('SELECT omega_bind_login($1::regrole,$2,$3)',[await login(name),target,kind]);
  }
  for(const [name,target] of [['events',account],['observer',journal]]){
    const role=await login(name);
    await pool.query('GRANT EXECUTE ON FUNCTION omega_role_can(text,text) TO '+role);
    for(const table of ['omega_journal_entries','omega_journal_heads']){
      await pool.query('GRANT SELECT ON '+table+' TO '+role);
      await pool.query('CREATE POLICY '+name+'_read ON '+table+' FOR SELECT TO '+role+
        " USING (journal_id='"+target+"')");
    }
  }
  const transport=await login('transport');
  await pool.query('GRANT UPDATE(attempts,dead_letter) ON drc_outbox TO '+transport);
  // One restricted observation writer. Do not grant the full CRF binder's unrelated rights.
  await pool.query("INSERT INTO crf_evidence_access(login_oid,tenant,access_kind) VALUES($1::regrole::oid,$2,'proof_writer')",[transport,tenant]);
  await pool.query('GRANT EXECUTE ON FUNCTION crf_evidence_role_can(text,text) TO '+transport);
  await pool.query('GRANT SELECT,INSERT,UPDATE(state,consumed_ms,execution_digest) ON sovereign_nonce TO '+transport);
  await pool.query('GRANT SELECT,INSERT ON w03_intake_receipt TO '+transport);
  for(const [table,column] of [['drc_inbox','state'],['drc_outbox','event_digest']]){
    await pool.query('ALTER TABLE '+table+' ENABLE ROW LEVEL SECURITY');
    await pool.query('GRANT SELECT,INSERT,UPDATE('+column+') ON '+table+' TO '+transport);
    await pool.query('CREATE POLICY scoped ON '+table+' TO '+transport+" USING (account_id='sandbox-ci-drc') WITH CHECK (account_id='sandbox-ci-drc')");
  }
  await pool.query('ALTER TABLE drc_delivery_ack ENABLE ROW LEVEL SECURITY');
  await pool.query('GRANT SELECT,INSERT ON drc_delivery_ack TO '+transport);
  await pool.query('CREATE POLICY scoped ON drc_delivery_ack TO '+transport+" USING (account_id='sandbox-ci-drc') WITH CHECK (account_id='sandbox-ci-drc')");
  await pool.query('ALTER TABLE drc_grant_revocation ENABLE ROW LEVEL SECURITY');
  await pool.query('GRANT SELECT,INSERT ON drc_grant_revocation TO '+transport);
  await pool.query('CREATE POLICY revoke_writer ON drc_grant_revocation TO '+transport+" USING (account_id='sandbox-ci-drc') WITH CHECK (account_id='sandbox-ci-drc')");
  const compute=new URL(urls.compute).username;
  await pool.query('GRANT SELECT ON drc_grant_revocation TO '+compute);
  await pool.query('GRANT EXECUTE ON FUNCTION crf_evidence_role_can(text,text) TO '+compute);
  for(const name of ['sovereign_nonce','w03_intake_receipt']){
    await pool.query('GRANT SELECT ON '+name+' TO '+compute);
    await pool.query('CREATE POLICY compute_observation ON '+name+' FOR SELECT TO '+compute+" USING (tenant='ci-drc')");
  }
  await pool.query('CREATE POLICY revoke_reader ON drc_grant_revocation FOR SELECT TO '+compute+" USING (account_id='sandbox-ci-drc')");
  return urls;
}

export async function verifyIsolation(urls,schema,tenant){
  const scoped=label=>new Pool({connectionString:urls[label],options:'-c search_path='+schema,max:1});
  const pools=['other','observer','events','transport','audit','compute'].map(scoped);
  const [other,reader,events,transport,writer,compute]=pools;
  try{
    assert.equal((await other.query('SELECT * FROM omega_journal_entries')).rowCount,0);
    assert.equal((await other.query('SELECT * FROM omega_journal_heads WHERE journal_id=$1',[journalFor(tenant)])).rowCount,0);
    assert.equal((await reader.query('SELECT * FROM omega_journal_entries')).rowCount,2);
    assert.equal((await events.query('SELECT * FROM omega_journal_entries')).rowCount,5);
    for(const [p,sql] of [[reader,'DELETE FROM omega_journal_entries'],[reader,'SELECT wire FROM drc_inbox'],
      [events,'UPDATE omega_journal_entries SET value=NULL'],[transport,'SELECT * FROM omega_journal_entries'],
      [transport,'UPDATE drc_grant_revocation SET statement=NULL'],[transport,'DELETE FROM drc_grant_revocation'],[compute,'DELETE FROM drc_grant_revocation'],[reader,'SELECT * FROM drc_grant_revocation'],
      [compute,'DELETE FROM w03_intake_receipt'],[compute,'UPDATE sovereign_nonce SET binding=NULL'],
      [transport,'UPDATE drc_delivery_ack SET proof=NULL'],[transport,'DELETE FROM drc_delivery_ack'],[transport,'DELETE FROM w03_intake_receipt'],[transport,'UPDATE sovereign_nonce SET binding=NULL'],[reader,'SELECT * FROM drc_delivery_ack'],[transport,'UPDATE drc_inbox SET wire=NULL'],[writer,'UPDATE omega_journal_entries SET value=NULL'],
      [writer,'DELETE FROM omega_journal_entries'],[writer,'TRUNCATE omega_journal_entries']])
      await assert.rejects(p.query(sql),{code:'42501'});
    console.log('RG_TENANT_ISOLATION_VERIFIED independent logins, scoped journals, read-only observer and delivery restrictions');
  }finally{await Promise.all(pools.map(p=>p.end()));}
}
