import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { Pool } from "pg";
import test from "node:test";
import assert from "node:assert/strict";
import { poolFor } from "./inference-fixture.mjs";
import { createPostgresOmegaJournal } from "../../../kratt-core/src/postgres-omega-journal.mjs";
import { createPostgresOmegaLeaseManager } from "../../../kratt-core/src/postgres-omega-lease.mjs";

const migrations = await Promise.all([
  "0005_omega_postgres_journal.sql", "0006_omega_execution_lease.sql", "0007_omega_role_isolation.sql",
].map(name => readFile(new URL(`../../../kratt-core/migrations/${name}`,import.meta.url),"utf8")));
const skip = !process.env.KRATT_INFERENCE_TEST_DATABASE_URL && "disposable loopback PostgreSQL not configured";
const denied = (promise, code="42501") => assert.rejects(promise,{code});
const entry = {idempotencyKey:"first",key:"fixture",value:{synthetic:true}};

test("independent database logins retain access only to their operation and journal", {skip}, async t => {
  const nonce = randomUUID().replaceAll("-","");
  const schema = "test_" + nonce;
  const admin = poolFor(schema); // validates loopback test DSN before role creation
  const roles = ["writer","lease","evidence","other"].map(kind => `role_${kind}_${nonce}`);
  const owner = `role_owner_${nonce}`;
  const pools = [];
  t.after(async () => {
    try {
      await Promise.all(pools.map(pool=>pool.end()));
      await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
      for(const role of [...roles,owner]) await admin.query(`DROP ROLE IF EXISTS ${role}`);
    } finally { await admin.end(); }
  });
  await admin.query(`CREATE ROLE ${owner} NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS`);
  await admin.query(`CREATE SCHEMA ${schema} AUTHORIZATION ${owner}`);
  const migrationOwner = new Pool({
    connectionString:process.env.KRATT_INFERENCE_TEST_DATABASE_URL,
    options:`-c search_path=${schema} -c role=${owner}`,
  });
  pools.push(migrationOwner);
  for (const migration of migrations) await migrationOwner.query(migration);
  await migrationOwner.query("INSERT INTO omega_journal_heads(journal_id,lease_required) VALUES ('alpha',true),('beta',true)");
  for (const [i, role] of roles.entries()) {
    const pw = randomUUID();
    await admin.query(`CREATE ROLE ${role} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS PASSWORD '${pw}'`);
    await migrationOwner.query("SELECT omega_bind_login($1::regrole,$2,$3)",[role,i===3?"beta":"alpha",i===3?"writer":["writer","lease","evidence"][i]]);
    const url = new URL(process.env.KRATT_INFERENCE_TEST_DATABASE_URL);
    url.username=role; url.password=pw;
    const pool=new Pool({connectionString:url.href,options:"-c search_path="+schema});
    pools.push(pool);
    assert.deepEqual((await pool.query("SELECT session_user AS login,current_user AS operative")).rows,[{login:role,operative:role}]);
  }
  const [,writer, operator, reader, other] = pools;
  const manager = createPostgresOmegaLeaseManager({pool:operator,journalId:"alpha"});
  const {lease} = await manager.acquire({ownerId:"worker",ttlMs:10_000});
  const journal = createPostgresOmegaJournal({pool:writer,journalId:"alpha",lease});
  await journal.open();
  assert.equal((await journal.put(entry)).sequence,1);
  assert.deepEqual((await reader.query("SELECT journal_id, entry_id FROM omega_journal_entries")).rows,[{journal_id:"alpha",entry_id:"first"}]);
  assert.equal((await other.query("SELECT journal_id FROM omega_journal_entries")).rowCount,0);
  assert.equal((await writer.query("SELECT journal_id FROM omega_journal_heads WHERE journal_id='beta'")).rowCount,0);
  assert.equal((await operator.query("SELECT journal_id FROM omega_journal_heads WHERE journal_id='beta'")).rowCount,0);
  await denied(writer.query("UPDATE omega_journal_heads SET lease_required=false WHERE journal_id='alpha'"));
  await denied(writer.query("UPDATE omega_journal_heads SET lease_epoch=lease_epoch+1 WHERE journal_id='alpha'"));
  await denied(writer.query("UPDATE omega_journal_entries SET value='{}' WHERE journal_id='alpha'"));
  await denied(writer.query("DELETE FROM omega_journal_entries WHERE journal_id='alpha'"));
  await denied(writer.query("TRUNCATE omega_journal_entries"));
  await denied(writer.query("INSERT INTO omega_journal_entries(journal_id,sequence,entry_id,kind,value,previous_hash,hash) VALUES('beta',1,'cross-journal','fixture','{}',repeat('0',64),repeat('a',64))"));
  await denied(writer.query("ALTER TABLE omega_journal_entries DISABLE ROW LEVEL SECURITY"));
  await denied(writer.query("CREATE TABLE omega_unapproved (id integer)"));
  await denied(writer.query("SELECT * FROM omega_journal_access"));
  await denied(writer.query("SELECT omega_bind_login(session_user::regrole,'alpha','lease')"));
  await denied(reader.query("SELECT value FROM omega_journal_entries"));
  await denied(reader.query("SELECT lease_owner FROM omega_journal_heads"));
  await denied(reader.query("UPDATE omega_journal_heads SET sequence=0"));
  await denied(operator.query("SELECT entry_id FROM omega_journal_entries"));
  await denied(operator.query("UPDATE omega_journal_heads SET hash=repeat('0',64)"));
  await denied(writer.query("UPDATE omega_journal_heads SET sequence=0 WHERE journal_id='alpha'"),"23514");
  assert.equal((await writer.query("UPDATE omega_journal_heads SET sequence=1 WHERE journal_id='beta'")).rowCount,0);
  assert.equal((await reader.query("SELECT sequence FROM omega_journal_heads")).rows[0].sequence,1);
  assert.equal((await manager.release(lease)).status,"RELEASED");
});
