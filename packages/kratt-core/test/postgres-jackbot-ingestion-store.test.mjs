import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  createPostgresJackbotIngestionStore,
  evaluateJackbotSourceFreshness,
} from "../src/postgres-jackbot-ingestion-store.mjs";

const STAMP = "2026-12-04T10:00:00.000Z";
const digest = value => "sha256:" + createHash("sha256").update(value, "utf8").digest("hex");
const binding = Object.freeze({
  principalRef: "principal-jackbot",
  provider: "github",
  accountRef: "github-account-main",
  operationId: "github.commits.read",
  resourceType: "repository",
  targetRef: "antonioportfelli-boop/KRATT-PRIME",
  originalTaskId: "task-original-01",
  requestDigest: digest("original task"),
  bindingDigest: digest("stable request shape"),
  sourceRef: "github:antonioportfelli-boop/KRATT-PRIME",
  freshnessThresholdMs: 300000,
});

function fakePool() {
  const state = { cursor: null, pages: [], freshness: null, calls: [] };
  const query = async (sql, values = []) => {
    const statement = sql.replace(/\s+/g, " ").trim();
    state.calls.push({ statement, values });
    if (["BEGIN", "COMMIT", "ROLLBACK"].includes(statement)) return { rowCount: 0, rows: [] };
    if (statement.startsWith("SELECT pg_advisory_xact_lock")) return { rowCount: 1, rows: [{}] };

    if (statement.startsWith("SELECT cursor_ref,state,current_page,created_at,expires_at FROM kratt_jackbot_ingestion_cursors")) {
      if (state.cursor && state.cursor.principal_ref === values[0] &&
          state.cursor.provider === values[1] && state.cursor.account_ref === values[2] &&
          state.cursor.operation_id === values[3] && state.cursor.resource_type === values[4] &&
          state.cursor.target_ref === values[5] &&
          (statement.includes("original_task_id=$7") ? state.cursor.original_task_id === values[6] &&
            state.cursor.binding_digest === values[7] : state.cursor.binding_digest === values[6] &&
            state.cursor.source_ref === values[7])) {
        return { rowCount: 1, rows: [{
          cursor_ref: state.cursor.cursor_ref, original_task_id: state.cursor.original_task_id,
          request_digest: state.cursor.request_digest, state: state.cursor.state,
          current_page: state.cursor.current_page, created_at: state.cursor.created_at,
          expires_at: state.cursor.expires_at,
        }] };
      }
      return { rowCount: 0, rows: [] };
    }

    if (statement.startsWith("INSERT INTO kratt_jackbot_ingestion_cursors")) {
      state.cursor = {
        cursor_hash: values[0], cursor_ref: values[1], principal_ref: values[2],
        provider: values[3], account_ref: values[4], operation_id: values[5],
        resource_type: values[6], target_ref: values[7], original_task_id: values[8],
        request_digest: values[9], binding_digest: values[10], source_ref: values[11],
        freshness_threshold_ms: values[12], current_page: 1, state: "CURSOR_CREATED",
        created_at: values[13], updated_at: values[13], expires_at: values[14],
        fencing_token: 0, lease_owner: null, lease_token: null, lease_until: null,
      };
      return { rowCount: 1, rows: [] };
    }

    if (statement.startsWith("SELECT cursor_ref,original_task_id,request_digest,state,current_page,created_at,expires_at FROM kratt_jackbot_ingestion_cursors")) {
      if (!state.cursor || state.cursor.principal_ref !== values[0] ||
          state.cursor.provider !== values[1] || state.cursor.account_ref !== values[2] ||
          state.cursor.operation_id !== values[3] || state.cursor.resource_type !== values[4] ||
          state.cursor.target_ref !== values[5] || state.cursor.binding_digest !== values[6] ||
          state.cursor.source_ref !== values[7] ||
          !["CURSOR_CREATED", "CURSOR_ACTIVE", "CURSOR_ADVANCED", "CURSOR_RETRYABLE"].includes(state.cursor.state)) {
        return { rowCount: 0, rows: [] };
      }
      return { rowCount: 1, rows: [{
        cursor_ref: state.cursor.cursor_ref, original_task_id: state.cursor.original_task_id,
        request_digest: state.cursor.request_digest, state: state.cursor.state,
        current_page: state.cursor.current_page, created_at: state.cursor.created_at,
        expires_at: state.cursor.expires_at,
      }] };
    }

    if (statement.startsWith("SELECT *, expires_at <= clock_timestamp()")) {
      if (!state.cursor || state.cursor.cursor_hash !== values[0]) return { rowCount: 0, rows: [] };
      const row = {
        ...state.cursor,
        expired: Date.parse(state.cursor.expires_at) <= Date.parse(STAMP),
        lease_active: !!state.cursor.lease_until && Date.parse(state.cursor.lease_until) > Date.parse(STAMP),
      };
      return { rowCount: 1, rows: [row] };
    }

    if (statement.startsWith("SELECT *, (lease_until > clock_timestamp())")) {
      if (!state.cursor || state.cursor.cursor_hash !== values[0]) return { rowCount: 0, rows: [] };
      return {
        rowCount: 1,
        rows: [{ ...state.cursor, lease_active: !!state.cursor.lease_until && Date.parse(state.cursor.lease_until) > Date.parse(STAMP) }],
      };
    }

    if (statement.startsWith("UPDATE kratt_jackbot_ingestion_cursors SET state='CURSOR_EXPIRED'")) {
      if (state.cursor) Object.assign(state.cursor, { state: "CURSOR_EXPIRED", lease_owner: null, lease_token: null, lease_until: null });
      return { rowCount: 1, rows: [] };
    }

    if (statement.startsWith("UPDATE kratt_jackbot_ingestion_cursors SET state='CURSOR_ACTIVE'")) {
      Object.assign(state.cursor, {
        state: "CURSOR_ACTIVE", lease_owner: values[1], lease_token: values[2],
        lease_until: values[3], fencing_token: values[4],
      });
      return { rowCount: 1, rows: [{ ...state.cursor }] };
    }

    if (statement.startsWith("SELECT page_request_digest,response_digest,result_ref,evidence_ref")) {
      const page = state.pages.find(item => item.cursor_hash === values[0] && item.page_number === values[1]);
      return { rowCount: page ? 1 : 0, rows: page ? [page] : [] };
    }

    if (statement.startsWith("INSERT INTO kratt_jackbot_ingestion_pages")) {
      state.pages.push({
        cursor_hash: values[0], page_number: values[1], page_request_digest: values[2],
        response_digest: values[3], result_ref: values[4], evidence_ref: values[5],
        observed_at: values[6], next_page: values[7],
      });
      return { rowCount: 1, rows: [] };
    }

    if (statement.startsWith("UPDATE kratt_jackbot_ingestion_cursors SET state=$2")) {
      Object.assign(state.cursor, {
        state: values[1], current_page: values[2], previous_evidence_ref: values[3],
        previous_result_ref: values[4], updated_at: values[5], lease_owner: values[6],
        lease_token: values[7], lease_until: values[8],
      });
      return { rowCount: 1, rows: [] };
    }

    if (statement.startsWith("INSERT INTO kratt_jackbot_source_freshness (source_ref,provider,account_ref,target_ref,operation_id,last_successful_request_at")) {
      state.freshness = {
        source_ref: values[0], provider: values[1], account_ref: values[2],
        target_ref: values[3], operation_id: values[4],
        last_successful_request_at: values[5], last_successful_page_at: values[5],
        last_complete_ingestion_at: values[6], last_failed_at: null,
        last_evidence_ref: values[7], cursor_hash: values[8], active_cursor_ref: values[9],
        freshness_threshold_ms: values[10], next_poll_at: null, last_error_code: null,
        evidence_expires_at: values[11], pagination_complete: values[12],
        enabled: true, updated_at: values[13],
      };
      return { rowCount: 1, rows: [] };
    }

    if (statement.startsWith("UPDATE kratt_jackbot_ingestion_cursors SET state=$5")) {
      if (!state.cursor || state.cursor.cursor_hash !== values[0] ||
          state.cursor.lease_owner !== values[1] || state.cursor.lease_token !== values[2] ||
          state.cursor.fencing_token !== values[3]) return { rowCount: 0, rows: [] };
      Object.assign(state.cursor, { state: values[4], lease_owner: null, lease_token: null, lease_until: null });
      return { rowCount: 1, rows: [{ cursor_hash: values[0] }] };
    }

    if (statement.startsWith("UPDATE kratt_jackbot_source_freshness SET last_failed_at")) {
      if (state.freshness) Object.assign(state.freshness, { last_failed_at: STAMP, last_error_code: values[1] });
      return { rowCount: 1, rows: [] };
    }

    if (statement.startsWith("UPDATE kratt_jackbot_ingestion_cursors SET state='CURSOR_INVALID'")) {
      if (!state.cursor || state.cursor.cursor_hash !== values[0] || state.cursor.principal_ref !== values[1]) {
        return { rowCount: 0, rows: [] };
      }
      Object.assign(state.cursor, { state: "CURSOR_INVALID", lease_owner: null, lease_token: null, lease_until: null });
      return { rowCount: 1, rows: [{ cursor_hash: values[0] }] };
    }

    if (statement.startsWith("UPDATE kratt_jackbot_ingestion_cursors SET state='CURSOR_BLOCKED'")) {
      if (!state.cursor || state.cursor.cursor_hash !== values[0] || state.cursor.principal_ref !== values[1]) {
        return { rowCount: 0, rows: [] };
      }
      Object.assign(state.cursor, { state: "CURSOR_BLOCKED", lease_owner: null, lease_token: null, lease_until: null });
      return { rowCount: 1, rows: [{ cursor_hash: values[0] }] };
    }

    if (statement.startsWith("SELECT * FROM kratt_jackbot_ingestion_cursors")) {
      if (!state.cursor || state.cursor.cursor_hash !== values[0] ||
          (values[1] !== null && state.cursor.principal_ref !== values[1])) return { rowCount: 0, rows: [] };
      return { rowCount: 1, rows: [{ ...state.cursor }] };
    }

    if (statement.startsWith("SELECT * FROM kratt_jackbot_source_freshness")) {
      if (!state.freshness || state.freshness.source_ref !== values[0]) return { rowCount: 0, rows: [] };
      return { rowCount: 1, rows: [{ ...state.freshness }] };
    }

    if (statement.startsWith("UPDATE kratt_jackbot_source_freshness SET enabled")) {
      if (!state.freshness || state.freshness.source_ref !== values[0]) return { rowCount: 0, rows: [] };
      state.freshness.enabled = values[1];
      return { rowCount: 1, rows: [{ source_ref: values[0] }] };
    }

    if (statement.startsWith("INSERT INTO kratt_jackbot_source_freshness (source_ref,provider,account_ref,target_ref,operation_id,last_failed_at")) {
      state.freshness = {
        ...(state.freshness ?? {}),
        source_ref: values[0], provider: values[1], account_ref: values[2],
        target_ref: values[3], operation_id: values[4], last_failed_at: STAMP,
        last_error_code: values[5], freshness_threshold_ms: values[6],
        pagination_complete: false, enabled: true, updated_at: STAMP,
      };
      return { rowCount: 1, rows: [] };
    }

    throw new Error("UNEXPECTED_SQL:" + statement);
  };
  return {
    state,
    async query(sql, values) { return query(sql, values); },
    async connect() { return { query, release() {} }; },
  };
}

async function cursorFixture() {
  const pool = fakePool();
  const store = createPostgresJackbotIngestionStore(pool, { clock: () => new Date(STAMP) });
  const created = await store.createCursor({ binding });
  const lease = await store.acquireCursor({ cursorRef: created.cursorRef, binding, workerId: "worker-jackbot" });
  return { pool, store, created, lease };
}

test("opaque cursor references are random; server-side record binds raw handle to its SHA-256 hash", async () => {
  const pool = fakePool();
  const store = createPostgresJackbotIngestionStore(pool, { clock: () => new Date(STAMP) });
  const created = await store.createCursor({ binding });
  assert.match(created.cursorRef, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(pool.state.cursor.cursor_hash, createHash("sha256").update(created.cursorRef).digest("hex"));
  assert.equal(pool.state.cursor.cursor_ref, created.cursorRef);
  assert.equal(pool.state.cursor.principal_ref, binding.principalRef);
  assert.equal(pool.state.cursor.provider, binding.provider);
  assert.equal(pool.state.cursor.original_task_id, binding.originalTaskId);
  assert.equal(pool.state.cursor.request_digest, binding.requestDigest);
  assert.equal(pool.state.cursor.cursor_ref, created.cursorRef);
  assert.equal(pool.state.cursor.state, "CURSOR_CREATED");
});

test("concurrent task creation for the same source reuses one serialized active cursor", async () => {
  const pool = fakePool();
  const store = createPostgresJackbotIngestionStore(pool, { clock: () => new Date(STAMP) });
  const first = await store.createCursor({ binding });
  const second = await store.createCursor({
    binding: {
      ...binding,
      originalTaskId: "task-original-02",
      requestDigest: digest("a later task for the same source"),
    },
  });
  assert.equal(first.cursorRef, second.cursorRef);
  assert.equal(second.duplicate, true);
  assert.equal(pool.state.calls.filter(call => call.statement.startsWith("SELECT pg_advisory_xact_lock")).length, 2);
});

test("cursor lease is bound to principal, provider, operation, account and target", async () => {
  const pool = fakePool();
  const store = createPostgresJackbotIngestionStore(pool, { clock: () => new Date(STAMP) });
  const created = await store.createCursor({ binding });
  const mismatches = [
    { ...binding, targetRef: "attacker/other-repo" },
    { ...binding, provider: "gitlab" },
    { ...binding, principalRef: "other-principal" },
    { ...binding, accountRef: "other-provider-account" },
    { ...binding, operationId: "github.other.read" },
  ];
  for (const mismatched of mismatches) {
    const rejected = await store.acquireCursor({
      cursorRef: created.cursorRef, binding: mismatched, workerId: "worker-attacker",
    });
    assert.deepEqual(rejected, {
      ok: false, code: "CURSOR_INVALID", reason: "CURSOR_BINDING_MISMATCH",
    });
  }
  assert.equal(await store.getCursor({ cursorRef: "A".repeat(43), principalRef: binding.principalRef }), null);
  assert.equal(pool.state.cursor.state, "CURSOR_CREATED");
  const acquired = await store.acquireCursor({ cursorRef: created.cursorRef, binding, workerId: "worker-jackbot" });
  assert.equal(acquired.ok, true);
  assert.equal(acquired.cursor.state, "CURSOR_ACTIVE");
  assert.equal(acquired.cursor.currentPage, 1);
  assert.ok(acquired.fencingToken > 0);
});

test("a fresh host can recover the pending opaque cursor after process restart", async () => {
  const { store, created, lease } = await cursorFixture();
  await store.commitPage({
    cursorRef: created.cursorRef, workerId: "worker-jackbot",
    leaseToken: lease.leaseToken, fencingToken: lease.fencingToken,
    page: 1, nextPage: 2, pageRequestDigest: digest("page one request"),
    responseDigest: digest("page one response"), resultRef: "result:page-one",
    evidenceRef: "evidence:page-one", observedAt: STAMP,
  });
  await store.releaseCursor({
    cursorRef: created.cursorRef, workerId: "worker-jackbot",
    leaseToken: lease.leaseToken, fencingToken: lease.fencingToken,
    state: "CURSOR_ADVANCED",
  });
  const resumed = await store.findResumableCursor({ binding: {
    principalRef: binding.principalRef, provider: binding.provider,
    accountRef: binding.accountRef, operationId: binding.operationId,
    resourceType: binding.resourceType, targetRef: binding.targetRef,
    bindingDigest: binding.bindingDigest, sourceRef: binding.sourceRef,
  } });
  assert.equal(resumed.cursorRef, created.cursorRef);
  assert.equal(resumed.originalTaskId, binding.originalTaskId);
  assert.equal(resumed.requestDigest, binding.requestDigest);
  assert.equal(resumed.currentPage, 2);
});

test("page evidence and result are committed before durable cursor advancement", async () => {
  const { pool, store, created, lease } = await cursorFixture();
  const result = await store.commitPage({
    cursorRef: created.cursorRef, workerId: "worker-jackbot",
    leaseToken: lease.leaseToken, fencingToken: lease.fencingToken,
    page: 1, nextPage: 2, pageRequestDigest: digest("page one request"),
    responseDigest: digest("page one response"), resultRef: "result:page-one",
    evidenceRef: "evidence:page-one", observedAt: STAMP,
  });
  assert.equal(result.ok, true);
  assert.equal(result.state, "CURSOR_ADVANCED");
  assert.equal(pool.state.pages.length, 1);
  assert.equal(pool.state.cursor.current_page, 2);
  assert.equal(pool.state.cursor.previous_evidence_ref, "evidence:page-one");
  assert.equal(pool.state.cursor.previous_result_ref, "result:page-one");
  assert.equal(pool.state.freshness.pagination_complete, false);
  const insertPage = pool.state.calls.findIndex(call => call.statement.startsWith("INSERT INTO kratt_jackbot_ingestion_pages"));
  const advanceCursor = pool.state.calls.findIndex(call => call.statement.startsWith("UPDATE kratt_jackbot_ingestion_cursors SET state=$2"));
  const writeFreshness = pool.state.calls.findIndex(call => call.statement.startsWith("INSERT INTO kratt_jackbot_source_freshness"));
  assert.ok(insertPage >= 0 && advanceCursor > insertPage && writeFreshness > advanceCursor);
});

test("fencing rejects a stale worker and a committed page replay is idempotent", async () => {
  const { store, created, lease } = await cursorFixture();
  const page = {
    cursorRef: created.cursorRef, workerId: "worker-jackbot",
    leaseToken: lease.leaseToken, fencingToken: lease.fencingToken,
    page: 1, nextPage: 2, pageRequestDigest: digest("page one request"),
    responseDigest: digest("page one response"), resultRef: "result:page-one",
    evidenceRef: "evidence:page-one", observedAt: STAMP,
  };
  const stale = await store.commitPage({ ...page, fencingToken: lease.fencingToken - 1 });
  assert.equal(stale.ok, false);
  assert.equal(stale.reason, "CURSOR_LEASE_LOST");
  assert.equal((await store.commitPage(page)).ok, true);
  const replay = await store.commitPage(page);
  assert.equal(replay.ok, true);
  assert.equal(replay.duplicate, true);
});

test("completed pagination is durable and source freshness is fresh only after completion", async () => {
  const { store, created, lease } = await cursorFixture();
  const result = await store.commitPage({
    cursorRef: created.cursorRef, workerId: "worker-jackbot",
    leaseToken: lease.leaseToken, fencingToken: lease.fencingToken,
    page: 1, nextPage: null, pageRequestDigest: digest("single page request"),
    responseDigest: digest("single page response"), resultRef: "result:complete",
    evidenceRef: "evidence:complete", observedAt: STAMP,
  });
  assert.equal(result.state, "CURSOR_COMPLETED");
  assert.equal((await store.getCursor({ cursorRef: created.cursorRef, principalRef: binding.principalRef })).state, "CURSOR_COMPLETED");
  const freshness = await store.getSourceFreshness({ sourceRef: binding.sourceRef });
  assert.equal(freshness.state, "FRESH");
  assert.equal(freshness.paginationComplete, true);
  assert.equal(freshness.lastCompleteIngestionAt, STAMP);
  assert.equal(freshness.verificationLevel, "PERSISTED_NOT_EXTERNALLY_VERIFIED");
  assert.equal((await store.acquireCursor({ cursorRef: created.cursorRef, binding, workerId: "worker-replay" })).code, "CURSOR_COMPLETED");
});

test("cursor revocation is principal-bound and blocks subsequent resumption", async () => {
  const { store, created } = await cursorFixture();
  const wrongPrincipal = await store.revokeCursor({ cursorRef: created.cursorRef, principalRef: "other-principal" });
  assert.equal(wrongPrincipal.ok, false);
  const revoked = await store.revokeCursor({ cursorRef: created.cursorRef, principalRef: binding.principalRef });
  assert.equal(revoked.ok, true);
  assert.equal((await store.getCursor({ cursorRef: created.cursorRef })).state, "CURSOR_BLOCKED");
  const resumed = await store.acquireCursor({ cursorRef: created.cursorRef, binding, workerId: "worker-jackbot" });
  assert.equal(resumed.code, "CURSOR_BLOCKED");
});

test("freshness distinguishes never-polled, partial, fresh, aging, stale, unavailable, expired evidence and disabled sources", () => {
  const now = Date.parse(STAMP);
  assert.equal(evaluateJackbotSourceFreshness(null, now).state, "UNKNOWN");
  assert.equal(evaluateJackbotSourceFreshness({ enabled: true }, now).state, "UNKNOWN");
  assert.equal(evaluateJackbotSourceFreshness({
    enabled: true, last_successful_page_at: STAMP, pagination_complete: false,
    freshness_threshold_ms: 300000,
  }, now).state, "AGING");
  assert.equal(evaluateJackbotSourceFreshness({
    enabled: true, last_successful_page_at: STAMP, last_complete_ingestion_at: STAMP,
    pagination_complete: true, freshness_threshold_ms: 300000,
  }, now).state, "FRESH");
  assert.equal(evaluateJackbotSourceFreshness({
    enabled: true, last_successful_page_at: new Date(now - 400000).toISOString(),
    last_complete_ingestion_at: new Date(now - 400000).toISOString(),
    pagination_complete: true, freshness_threshold_ms: 300000,
  }, now).state, "AGING");
  assert.equal(evaluateJackbotSourceFreshness({
    enabled: true, last_successful_page_at: new Date(now - 900000).toISOString(),
    last_complete_ingestion_at: new Date(now - 900000).toISOString(),
    pagination_complete: true, freshness_threshold_ms: 300000,
  }, now).state, "STALE");
  assert.equal(evaluateJackbotSourceFreshness({
    enabled: true, last_successful_page_at: STAMP, last_failed_at: new Date(now + 1).toISOString(),
    pagination_complete: true, freshness_threshold_ms: 300000,
  }, now).state, "UNAVAILABLE");
  assert.equal(evaluateJackbotSourceFreshness({
    enabled: true, last_successful_page_at: STAMP, evidence_expires_at: new Date(now - 1).toISOString(),
    pagination_complete: true, freshness_threshold_ms: 300000,
  }, now).state, "REVALIDATION_REQUIRED");
  assert.equal(evaluateJackbotSourceFreshness({
    enabled: false, last_successful_page_at: STAMP, pagination_complete: true,
  }, now).state, "UNAVAILABLE");
});

test("cursor expiry is rechecked at page commit, not only when the lease is acquired", async () => {
  const { pool, store, created, lease } = await cursorFixture();
  pool.state.cursor.expires_at = new Date(Date.parse(STAMP) - 1).toISOString();
  const result = await store.commitPage({
    cursorRef: created.cursorRef, workerId: "worker-jackbot",
    leaseToken: lease.leaseToken, fencingToken: lease.fencingToken,
    page: 1, nextPage: null, pageRequestDigest: digest("expired page request"),
    responseDigest: digest("expired page response"), resultRef: "result:expired",
    evidenceRef: "evidence:expired", observedAt: STAMP,
  });
  assert.deepEqual(result, { ok: false, reason: "CURSOR_EXPIRED" });
  assert.equal(pool.state.cursor.state, "CURSOR_EXPIRED");
  assert.equal(pool.state.pages.length, 0);
});

test("cursor expires, lease expires, and a recovered worker receives a new fencing token", async () => {
  const { pool, store, created, lease } = await cursorFixture();
  pool.state.cursor.lease_until = new Date(Date.parse(STAMP) - 1).toISOString();
  const recovered = await store.acquireCursor({ cursorRef: created.cursorRef, binding, workerId: "worker-recovered" });
  assert.equal(recovered.ok, true);
  assert.equal(recovered.fencingToken, lease.fencingToken + 1);
  assert.equal(recovered.cursor.currentPage, 1);

  pool.state.cursor.expires_at = new Date(Date.parse(STAMP) - 1).toISOString();
  const expired = await store.acquireCursor({ cursorRef: created.cursorRef, binding, workerId: "worker-after-expiry" });
  assert.equal(expired.ok, false);
  assert.equal(expired.code, "CURSOR_EXPIRED");
  assert.equal(pool.state.cursor.state, "CURSOR_EXPIRED");
});

test("one active cursor lease blocks a concurrent worker until lease expiry", async () => {
  const { store, created } = await cursorFixture();
  const blocked = await store.acquireCursor({ cursorRef: created.cursorRef, binding, workerId: "worker-concurrent" });
  assert.deepEqual(blocked, { ok: false, code: "CURSOR_BLOCKED", reason: "CURSOR_LEASE_HELD" });
});

test("principal-bound cursor invalidation blocks all subsequent reuse", async () => {
  const { store, created, pool } = await cursorFixture();
  const denied = await store.invalidateCursor({ cursorRef: created.cursorRef, principalRef: "other-principal" });
  assert.equal(denied.ok, false);
  const invalidated = await store.invalidateCursor({ cursorRef: created.cursorRef, principalRef: binding.principalRef });
  assert.equal(invalidated.ok, true);
  assert.equal(pool.state.cursor.state, "CURSOR_INVALID");
  const resumed = await store.acquireCursor({ cursorRef: created.cursorRef, binding, workerId: "worker-invalidated" });
  assert.equal(resumed.code, "CURSOR_INVALID");
});

test("source failure and disablement do not erase the last successful checkpoint", async () => {
  const { store, created, lease, pool } = await cursorFixture();
  await store.commitPage({
    cursorRef: created.cursorRef, workerId: "worker-jackbot",
    leaseToken: lease.leaseToken, fencingToken: lease.fencingToken,
    page: 1, nextPage: null, pageRequestDigest: digest("page request"),
    responseDigest: digest("page response"), resultRef: "result:good",
    evidenceRef: "evidence:good", observedAt: STAMP,
  });
  await store.recordSourceFailure({ binding, errorCode: "PROVIDER_TIMEOUT" });
  const unavailable = await store.getSourceFreshness({ sourceRef: binding.sourceRef });
  assert.equal(unavailable.state, "UNAVAILABLE");
  assert.equal(unavailable.evidenceRef, "evidence:good");
  assert.equal(pool.state.freshness.last_evidence_ref, "evidence:good");
  await store.setSourceEnabled({ sourceRef: binding.sourceRef, enabled: false });
  assert.equal((await store.getSourceFreshness({ sourceRef: binding.sourceRef })).state, "UNAVAILABLE");
});
