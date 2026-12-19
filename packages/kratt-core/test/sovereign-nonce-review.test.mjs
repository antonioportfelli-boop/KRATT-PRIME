import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './tw4-fixture.mjs';
import { NONCE_KIND, createPostgresNonceLedger } from '../src/sovereign-nonce-ledger.mjs';
import { digest } from '../src/sovereign-cia-trust.mjs';

test('bound nonce review is a primary-only SELECT and never mutates expiry or state', async () => {
  const f = await fixture();
  const nonce = f.request.nonce;
  const now = Date.now();
  const statements = [];
  const pool = {
    async query(sql, params) {
      statements.push({ sql, params });
      return {
        rows: [{
          state: 'BOUND',
          binding: digest(NONCE_KIND, nonce.body),
          issued_ms: String(nonce.body.issuedAt),
          expires_ms: String(nonce.body.expiresAt),
          now_ms: String(now),
        }],
      };
    },
  };
  const ledger = createPostgresNonceLedger({ ...f.host, pool });
  const result = await ledger.inspectBound(nonce);
  assert.equal(result.status, 'BOUND');
  assert.equal(result.admission, 'DENY');
  assert.equal(statements.length, 1);
  assert.match(statements[0].sql.trim(), /^SELECT\\b/i);
  assert.match(statements[0].sql, /NOT pg_is_in_recovery\\(\\)/);
  assert.doesNotMatch(statements[0].sql, /\\b(?:INSERT|UPDATE|DELETE|MERGE|BEGIN|COMMIT|ROLLBACK|FOR\\s+UPDATE)\\b/i);
  assert.deepEqual(statements[0].params, [f.host.tenant, nonce.body.nonceId]);
});

test('bound nonce review fails closed for expiry, wrong binding, and unavailable primary', async () => {
  const f = await fixture();
  const nonce = f.request.nonce;
  const row = {
    state: 'BOUND',
    binding: digest(NONCE_KIND, nonce.body),
    issued_ms: String(nonce.body.issuedAt),
    expires_ms: String(nonce.body.expiresAt),
    now_ms: String(nonce.body.expiresAt),
  };
  const make = value => createPostgresNonceLedger({
    ...f.host,
    pool: { query: async () => ({ rows: [value] }) },
  });
  assert.equal((await make(row).inspectBound(nonce)).status, 'EXPIRED');
  assert.equal((await make({ ...row, state: 'CONSUMED' }).inspectBound(nonce)).reason, 'NOT_BOUND');
  assert.equal((await make({ ...row, binding: 'sha256:' + '0'.repeat(64), now_ms: String(Date.now()) })
    .inspectBound(nonce)).reason, 'BINDING_MISMATCH');
  const unavailable = createPostgresNonceLedger({ ...f.host, pool: { query: async () => { throw Error('offline'); } } });
  assert.equal((await unavailable.inspectBound(nonce)).reason, 'LEDGER_UNAVAILABLE');
});
