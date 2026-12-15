import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import pg from 'pg';

const url=process.env.KRATT_INFERENCE_TEST_DATABASE_URL;
const digest='sha256:'+'a'.repeat(64);
const nonceA='a'.repeat(64),nonceB='b'.repeat(64);
const hash='c'.repeat(64);

test('FTC-18 enforces tenant-scoped CRF writer, verifier and observatory database roles',
  {skip:!url},async()=>{
    const admin=new pg.Pool({connectionString:url,max:4});
    const schema='ftcr_'+randomBytes(8).toString('hex');
    const roles=['writer','verifier','observatory'].map(x=>'ftc_'+x+'_'+randomBytes(3).toString('hex'));
    const passwords=roles.map(()=>randomBytes(24).toString('base64url'));
    const pools=[];
    let createdSchema=false,createdRoles=[];
    const runAs=(index)=>{
      const u=new URL(url);
      u.username=roles[index];
      u.password=passwords[index];
      return new pg.Pool({connectionString:u.toString(),options:'-c search_path='+schema,max:1});
    };
    const denied=async promise=>assert.rejects(promise,/permission denied|row-level security policy|CRF_VERIFIED_EVIDENCE_TRUNCATE_DENIED|CRF_ROLE_BINDING_REFUSED/i);
    const insertEvidence=async(client,tenant,nonce,task)=>client.query(
      'INSERT INTO crf_verified_evidence (tenant,nonce,manifest_digest,observation_digest,receipt_digest,request_digest,evidence_digest,source_commit,account_id,task_id,settlement_digest,journal_id,journal_sequence,journal_entry_hash,trust_revision,verified_at,receipt,evidence) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,1,$13,1,1000,$14::jsonb,$15::jsonb)',
      [tenant,nonce,digest,digest,digest,digest,digest,'d'.repeat(40),'sandbox-'+tenant,task,digest,'sandbox-'+tenant,hash,
       JSON.stringify({taskId:task}),JSON.stringify({taskId:task})]
    );

    try {
      assert.equal((await admin.query('SELECT current_database() AS name')).rows[0].name,'kratt_inference_test');
      await admin.query('CREATE SCHEMA '+schema); createdSchema=true;
      const owner=new pg.Pool({connectionString:url,options:'-c search_path='+schema,max:2});
      pools.push(owner);
      for(const migration of [
        '../../../kratt-core/migrations/0005_omega_postgres_journal.sql',
        '../../../kratt-core/migrations/0010_crf_proof.sql',
        '../../../kratt-core/migrations/0011_crf_verified_evidence.sql',
        '../../../kratt-core/migrations/0012_crf_evidence_roles.sql'
      ]) await owner.query(readFileSync(new URL(migration,import.meta.url),'utf8'));

      const tenantA='tenant-ftc-a',tenantB='tenant-ftc-b';
      await owner.query('INSERT INTO crf_release_floor(tenant,revision,manifest_digest) VALUES ($1,1,$3),($2,1,$3)',
        [tenantA,tenantB,digest]);
      await owner.query(
        'INSERT INTO crf_challenge(tenant,nonce,revision,manifest_digest,source,destination,issued_at,expires_at) VALUES ($1,$2,1,$5,$6,$7,1000,2000),($3,$4,1,$5,$6,$7,1000,2000)',
        [tenantA,nonceA,tenantB,nonceB,digest,'goliath-os','kratt-prime']
      );
      await insertEvidence(owner,tenantA,nonceA,'task-a');
      await insertEvidence(owner,tenantB,nonceB,'task-b');

      for(let i=0;i<roles.length;i++) {
        await admin.query('CREATE ROLE '+roles[i]+' LOGIN PASSWORD \''+passwords[i]+'\'');
        createdRoles.push(roles[i]);
        const access=['proof_writer','verifier','observatory'][i];
        await owner.query('SELECT crf_bind_evidence_login($1::regrole,$2,$3)',[roles[i],'tenant-ftc-a',access]);
      }
      const writer=runAs(0),verifier=runAs(1),observatory=runAs(2);
      pools.push(writer,verifier,observatory);

      assert.equal((await writer.query('SELECT count(*) FROM crf_verified_evidence')).rows[0].count,'1');
      assert.equal((await writer.query('SELECT count(*) FROM crf_challenge')).rows[0].count,'1');
      const ownChallenge=await writer.query(
        'UPDATE crf_challenge SET consumed_at=1100,observation_digest=$3,receipt_digest=$3 WHERE tenant=$1 AND nonce=$2',
        [tenantA,nonceA,digest]);
      assert.equal(ownChallenge.rowCount,1);
      const crossTenant=await writer.query(
        'UPDATE crf_challenge SET consumed_at=1101,observation_digest=$3,receipt_digest=$3 WHERE tenant=$1 AND nonce=$2',
        [tenantB,nonceB,digest]);
      assert.equal(crossTenant.rowCount,0);
      await denied(writer.query('DELETE FROM crf_challenge WHERE tenant=$1 AND nonce=$2',[tenantA,nonceA]));
      await denied(writer.query('UPDATE crf_verified_evidence SET evidence_digest=$1 WHERE tenant=$2',[digest,tenantA]));
      await denied(writer.query('DELETE FROM crf_verified_evidence WHERE tenant=$1',[tenantA]));
      await denied(writer.query('TRUNCATE crf_verified_evidence'));
      await denied(writer.query('CREATE TABLE unauthorized_ddl(id integer)'));
      await denied(writer.query('INSERT INTO crf_verified_evidence (tenant,nonce,manifest_digest,observation_digest,receipt_digest,request_digest,evidence_digest,source_commit,account_id,task_id,settlement_digest,journal_id,journal_sequence,journal_entry_hash,trust_revision,verified_at,receipt,evidence) VALUES ($1,$2,$3,$3,$3,$3,$3,$4,$5,$6,$3,$5,1,$7,1,1000,$8::jsonb,$8::jsonb)',
        [tenantB,'f'.repeat(64),digest,'d'.repeat(40),'sandbox-tenant-ftc-b','task-cross',hash,'{}']));

      assert.equal((await verifier.query('SELECT count(*) FROM crf_verified_evidence')).rows[0].count,'1');
      assert.equal((await verifier.query('SELECT count(*) FROM crf_challenge')).rows[0].count,'1');
      await denied(verifier.query('UPDATE crf_challenge SET consumed_at=1200 WHERE tenant=$1',[tenantA]));
      await denied(verifier.query('INSERT INTO crf_verified_evidence (tenant,nonce,manifest_digest,observation_digest,receipt_digest,request_digest,evidence_digest,source_commit,account_id,task_id,settlement_digest,journal_id,journal_sequence,journal_entry_hash,trust_revision,verified_at,receipt,evidence) VALUES ($1,$2,$3,$3,$3,$3,$3,$4,$5,$6,$3,$5,1,$7,1,1000,$8::jsonb,$8::jsonb)',
        [tenantA,'e'.repeat(64),digest,'d'.repeat(40),'sandbox-tenant-ftc-a','task-verifier',hash,'{}']));

      assert.equal((await observatory.query('SELECT count(*) FROM crf_verified_evidence')).rows[0].count,'1');
      await denied(observatory.query('SELECT * FROM crf_challenge'));
      await denied(observatory.query('INSERT INTO crf_verified_evidence (tenant,nonce,manifest_digest,observation_digest,receipt_digest,request_digest,evidence_digest,source_commit,account_id,task_id,settlement_digest,journal_id,journal_sequence,journal_entry_hash,trust_revision,verified_at,receipt,evidence) VALUES ($1,$2,$3,$3,$3,$3,$3,$4,$5,$6,$3,$5,1,$7,1,1000,$8::jsonb,$8::jsonb)',
        [tenantA,'9'.repeat(64),digest,'d'.repeat(40),'sandbox-tenant-ftc-a','task-observatory',hash,'{}']));

      await denied(owner.query('TRUNCATE crf_verified_evidence'));
      console.log('FTC_ROLE_ISOLATION_CONFIRMED');
    } finally {
      for(const pool of pools) await pool.end();
      if(createdSchema) await admin.query('DROP SCHEMA '+schema+' CASCADE');
      for(const role of createdRoles) await admin.query('DROP ROLE IF EXISTS '+role);
      await admin.end();
    }
  });
