import { createHash, randomBytes, randomUUID } from "node:crypto";

const CURSOR_REF = /^[A-Za-z0-9_-]{43}$/;
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,191}$/;
const REF = /^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,254}$/;
const DIGEST = /^sha256:[a-f0-9]{64}$/;
const ERROR_CODE = /^[A-Z0-9_:-]{1,96}$/;
const CURSOR_STATES = new Set([
  "CURSOR_CREATED", "CURSOR_ACTIVE", "CURSOR_ADVANCED", "CURSOR_COMPLETED",
  "CURSOR_EXPIRED", "CURSOR_INVALID", "CURSOR_BLOCKED", "CURSOR_RETRYABLE",
]);
const FRESHNESS_STATES = new Set([
  "FRESH", "AGING", "STALE", "UNKNOWN", "UNAVAILABLE", "REVALIDATION_REQUIRED",
]);
const TERMINAL_CURSOR_STATES = new Set([
  "CURSOR_COMPLETED", "CURSOR_EXPIRED", "CURSOR_INVALID", "CURSOR_BLOCKED",
]);

const sha256 = value => createHash("sha256").update(value, "utf8").digest("hex");
const cursorHash = value => sha256(value);

function iso(value) {
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) throw new TypeError("JACKBOT_INGESTION_CLOCK_INVALID");
  return date.toISOString();
}

function validIso(value) {
  return value instanceof Date ? Number.isFinite(value.getTime())
    : typeof value === "string" && Number.isFinite(Date.parse(value));
}

function record(value) {
  return !!value && typeof value === "object" && !Array.isArray(value) &&
    [Object.prototype, null].includes(Object.getPrototypeOf(value));
}

function normalizeBinding(input) {
  if (!record(input) ||
      !ID.test(input.principalRef ?? "") ||
      !/^[a-z][a-z0-9_-]{1,31}$/.test(input.provider ?? "") ||
      !REF.test(input.accountRef ?? "") ||
      !/^[a-z][a-z0-9._-]{1,95}$/.test(input.operationId ?? "") ||
      !/^[a-z][a-z0-9_-]{1,63}$/.test(input.resourceType ?? "") ||
      !REF.test(input.targetRef ?? "") ||
      !ID.test(input.originalTaskId ?? "") ||
      !DIGEST.test(input.requestDigest ?? "") ||
      !DIGEST.test(input.bindingDigest ?? "") ||
      !REF.test(input.sourceRef ?? "") ||
      !Number.isSafeInteger(input.freshnessThresholdMs ?? 300000) ||
      (input.freshnessThresholdMs ?? 300000) < 1000 ||
      (input.freshnessThresholdMs ?? 300000) > 30 * 24 * 60 * 60 * 1000) {
    throw new TypeError("JACKBOT_CURSOR_BINDING_INVALID");
  }
  return Object.freeze({
    principalRef: input.principalRef,
    provider: input.provider,
    accountRef: input.accountRef,
    operationId: input.operationId,
    resourceType: input.resourceType,
    targetRef: input.targetRef,
    originalTaskId: input.originalTaskId,
    requestDigest: input.requestDigest,
    bindingDigest: input.bindingDigest,
    sourceRef: input.sourceRef,
    freshnessThresholdMs: input.freshnessThresholdMs ?? 300000,
  });
}

function cursorView(row) {
  return Object.freeze({
    state: row.state,
    principalRef: row.principal_ref,
    provider: row.provider,
    accountRef: row.account_ref,
    operationId: row.operation_id,
    resourceType: row.resource_type,
    targetRef: row.target_ref,
    originalTaskId: row.original_task_id,
    requestDigest: row.request_digest,
    bindingDigest: row.binding_digest,
    sourceRef: row.source_ref,
    currentPage: Number(row.current_page),
    previousEvidenceRef: row.previous_evidence_ref ?? null,
    previousResultRef: row.previous_result_ref ?? null,
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
    expiresAt: iso(row.expires_at),
    fencingToken: Number(row.fencing_token),
  });
}

function assertCursorRef(value) {
  if (typeof value !== "string" || !CURSOR_REF.test(value)) {
    throw new TypeError("JACKBOT_CURSOR_REFERENCE_INVALID");
  }
  return value;
}

function evaluateJackbotSourceFreshness(source, now = Date.now()) {
  const time = now instanceof Date ? now.getTime() : typeof now === "string" ? Date.parse(now) : now;
  if (!Number.isFinite(time)) throw new TypeError("JACKBOT_FRESHNESS_CLOCK_INVALID");
  if (!source || !record(source)) return Object.freeze({ state: "UNKNOWN", reason: "SOURCE_NOT_OBSERVED" });
  if (source.enabled === false) return Object.freeze({ state: "UNAVAILABLE", reason: "SOURCE_DISABLED" });
  const lastPage = source.last_successful_page_at ?? source.lastSuccessfulPageAt ?? null;
  const lastComplete = source.last_complete_ingestion_at ?? source.lastCompleteIngestionAt ?? null;
  const lastFailed = source.last_failed_at ?? source.lastFailedAt ?? null;
  const evidenceExpiry = source.evidence_expires_at ?? source.evidenceExpiresAt ?? null;
  const threshold = Number(source.freshness_threshold_ms ?? source.freshnessThresholdMs ?? 300000);
  const complete = source.pagination_complete ?? source.paginationComplete ?? false;
  if (!Number.isSafeInteger(threshold) || threshold < 1000 || threshold > 30 * 24 * 60 * 60 * 1000) {
    return Object.freeze({ state: "UNKNOWN", reason: "FRESHNESS_POLICY_INVALID" });
  }
  if (!validIso(lastPage)) {
    return Object.freeze({ state: lastFailed && validIso(lastFailed) ? "UNAVAILABLE" : "UNKNOWN",
      reason: lastFailed ? "LAST_ATTEMPT_FAILED" : "SOURCE_NEVER_POLLED" });
  }
  if (validIso(lastFailed) && Date.parse(lastFailed) >= Date.parse(lastPage)) {
    return Object.freeze({ state: "UNAVAILABLE", reason: "RECENT_SOURCE_FAILURE" });
  }
  if (validIso(evidenceExpiry) && Date.parse(evidenceExpiry) <= time) {
    return Object.freeze({ state: "REVALIDATION_REQUIRED", reason: "SOURCE_EVIDENCE_EXPIRED" });
  }
  const age = Math.max(0, time - Date.parse(lastPage));
  const completeAt = validIso(lastComplete) ? Date.parse(lastComplete) : null;
  if (!complete || completeAt === null) {
    return Object.freeze({
      state: age <= threshold * 2 ? "AGING" : "STALE",
      reason: "INGESTION_INCOMPLETE",
      ageMs: age,
    });
  }
  if (age <= threshold) return Object.freeze({ state: "FRESH", reason: "COMPLETE_INGESTION_CURRENT", ageMs: age });
  if (age <= threshold * 2) return Object.freeze({ state: "AGING", reason: "COMPLETE_INGESTION_AGING", ageMs: age });
  return Object.freeze({ state: "STALE", reason: "COMPLETE_INGESTION_STALE", ageMs: age });
}

async function transaction(pool, work) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await work(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    try { await client.query("ROLLBACK"); } catch {}
    throw error;
  } finally {
    client.release();
  }
}

/**
 * PostgreSQL-backed JACKBOT ingestion cursor and freshness store.
 *
 * Cursor references are random 256-bit values returned once to the caller;
 * only their SHA-256 hashes are persisted. Page checkpoints and source freshness
 * updates are committed together after the caller has persisted evidence and result.
 * This adapter does not provision a database or apply migrations.
 */
export function createPostgresJackbotIngestionStore(pool, {
  clock = () => new Date(),
  defaultTtlMs = 24 * 60 * 60 * 1000,
  defaultLeaseMs = 60_000,
  evidenceTtlMs = 7 * 24 * 60 * 60 * 1000,
} = {}) {
  if (!pool || typeof pool.connect !== "function") throw new TypeError("JACKBOT_INGESTION_POSTGRES_POOL_REQUIRED");
  if (typeof clock !== "function" ||
      !Number.isSafeInteger(defaultTtlMs) || defaultTtlMs < 60_000 || defaultTtlMs > 30 * 24 * 60 * 60 * 1000 ||
      !Number.isSafeInteger(defaultLeaseMs) || defaultLeaseMs < 5_000 || defaultLeaseMs > 15 * 60 * 1000 ||
      !Number.isSafeInteger(evidenceTtlMs) || evidenceTtlMs < 60_000 || evidenceTtlMs > 365 * 24 * 60 * 60 * 1000) {
    throw new TypeError("JACKBOT_INGESTION_POSTGRES_CONFIGURATION_INVALID");
  }

  async function createCursor({ binding: input, ttlMs = defaultTtlMs } = {}) {
    const binding = normalizeBinding(input);
    if (!Number.isSafeInteger(ttlMs) || ttlMs < 60_000 || ttlMs > 30 * 24 * 60 * 60 * 1000) {
      throw new TypeError("JACKBOT_CURSOR_TTL_INVALID");
    }
    return transaction(pool, async client => {
      const lockKey = [
        binding.principalRef, binding.provider, binding.accountRef, binding.operationId,
        binding.resourceType, binding.targetRef, binding.bindingDigest,
      ].join("|");
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1)::bigint)", [lockKey]);
      const prior = await client.query(
        "SELECT cursor_ref,state,current_page,created_at,expires_at FROM kratt_jackbot_ingestion_cursors WHERE principal_ref=$1 AND provider=$2 AND account_ref=$3 AND operation_id=$4 AND resource_type=$5 AND target_ref=$6 AND binding_digest=$7 AND source_ref=$8 AND state IN ('CURSOR_CREATED','CURSOR_ACTIVE','CURSOR_ADVANCED','CURSOR_RETRYABLE') AND expires_at>clock_timestamp() ORDER BY updated_at DESC LIMIT 1",
        [binding.principalRef,binding.provider,binding.accountRef,binding.operationId,
          binding.resourceType,binding.targetRef,binding.bindingDigest,binding.sourceRef],
      );
      if (prior.rowCount === 1) {
        const row = prior.rows[0];
        return Object.freeze({
          cursorRef: row.cursor_ref, originalTaskId: row.original_task_id,
          requestDigest: row.request_digest, state: row.state, currentPage: Number(row.current_page),
          createdAt: iso(row.created_at), expiresAt: iso(row.expires_at), duplicate: true,
        });
      }
      const cursorRef = randomBytes(32).toString("base64url");
      const now = iso(clock());
      const expiresAt = new Date(Date.parse(now) + ttlMs).toISOString();
      const hash = cursorHash(cursorRef);
      const inserted = await client.query(
        "INSERT INTO kratt_jackbot_ingestion_cursors (cursor_hash,cursor_ref,principal_ref,provider,account_ref,operation_id,resource_type,target_ref,original_task_id,request_digest,binding_digest,source_ref,current_page,state,freshness_threshold_ms,created_at,updated_at,expires_at,fencing_token) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,1,'CURSOR_CREATED',$13,$14,$14,$15,0) ON CONFLICT (principal_ref,provider,account_ref,operation_id,resource_type,target_ref,original_task_id,binding_digest) DO NOTHING RETURNING cursor_hash",
        [hash,cursorRef,binding.principalRef,binding.provider,binding.accountRef,binding.operationId,
          binding.resourceType,binding.targetRef,binding.originalTaskId,binding.requestDigest,
          binding.bindingDigest,binding.sourceRef,binding.freshnessThresholdMs,now,expiresAt],
      );
      if (inserted.rowCount !== 1) {
        const duplicate = await client.query(
          "SELECT cursor_ref,state,current_page,created_at,expires_at FROM kratt_jackbot_ingestion_cursors WHERE principal_ref=$1 AND provider=$2 AND account_ref=$3 AND operation_id=$4 AND resource_type=$5 AND target_ref=$6 AND original_task_id=$7 AND binding_digest=$8",
          [binding.principalRef,binding.provider,binding.accountRef,binding.operationId,
            binding.resourceType,binding.targetRef,binding.originalTaskId,binding.bindingDigest],
        );
        if (duplicate.rowCount !== 1) throw new Error("JACKBOT_CURSOR_UNIQUE_CONFLICT");
        const row = duplicate.rows[0];
        return Object.freeze({
          cursorRef: row.cursor_ref, originalTaskId: row.original_task_id,
          requestDigest: row.request_digest, state: row.state, currentPage: Number(row.current_page),
          createdAt: iso(row.created_at), expiresAt: iso(row.expires_at), duplicate: true,
        });
      }
      return Object.freeze({
        cursorRef, originalTaskId: binding.originalTaskId, requestDigest: binding.requestDigest,
        state: "CURSOR_CREATED", currentPage: 1, createdAt: now, expiresAt,
      });
    });
  }

  async function findResumableCursor({ binding: input } = {}) {
    if (!record(input) || !ID.test(input.principalRef ?? "") ||
        !/^[a-z][a-z0-9_-]{1,31}$/.test(input.provider ?? "") ||
        !REF.test(input.accountRef ?? "") ||
        !/^[a-z][a-z0-9._-]{1,95}$/.test(input.operationId ?? "") ||
        !/^[a-z][a-z0-9_-]{1,63}$/.test(input.resourceType ?? "") ||
        !REF.test(input.targetRef ?? "") || !DIGEST.test(input.bindingDigest ?? "") ||
        !REF.test(input.sourceRef ?? "")) {
      throw new TypeError("JACKBOT_CURSOR_RESUME_BINDING_INVALID");
    }
    const result = await pool.query(
      "SELECT cursor_ref,original_task_id,request_digest,state,current_page,created_at,expires_at FROM kratt_jackbot_ingestion_cursors WHERE principal_ref=$1 AND provider=$2 AND account_ref=$3 AND operation_id=$4 AND resource_type=$5 AND target_ref=$6 AND binding_digest=$7 AND source_ref=$8 AND state IN ('CURSOR_CREATED','CURSOR_ACTIVE','CURSOR_ADVANCED','CURSOR_RETRYABLE') AND expires_at>clock_timestamp() ORDER BY updated_at DESC LIMIT 1",
      [input.principalRef,input.provider,input.accountRef,input.operationId,input.resourceType,
        input.targetRef,input.bindingDigest,input.sourceRef],
    );
    if (result.rowCount !== 1) return null;
    const row = result.rows[0];
    return Object.freeze({
      cursorRef: row.cursor_ref, originalTaskId: row.original_task_id,
      requestDigest: row.request_digest, state: row.state,
      currentPage: Number(row.current_page), createdAt: iso(row.created_at), expiresAt: iso(row.expires_at),
    });
  }

  async function acquireCursor({ cursorRef, binding: input, workerId, leaseMs = defaultLeaseMs } = {}) {
    assertCursorRef(cursorRef);
    const binding = normalizeBinding(input);
    if (!ID.test(workerId ?? "") || !Number.isSafeInteger(leaseMs) || leaseMs < 5_000 || leaseMs > 15 * 60 * 1000) {
      throw new TypeError("JACKBOT_CURSOR_LEASE_OPTIONS_INVALID");
    }
    const token = "jackbot-cursor-lease:" + randomUUID();
    return transaction(pool, async client => {
      const selected = await client.query(
        "SELECT *, expires_at <= clock_timestamp() AS expired, (lease_until > clock_timestamp()) AS lease_active FROM kratt_jackbot_ingestion_cursors WHERE cursor_hash=$1 FOR UPDATE",
        [cursorHash(cursorRef)],
      );
      const row = selected.rows?.[0];
      if (!row) return Object.freeze({ ok: false, code: "CURSOR_INVALID", reason: "CURSOR_NOT_FOUND" });
      const matches = row.principal_ref === binding.principalRef &&
        row.provider === binding.provider && row.account_ref === binding.accountRef &&
        row.operation_id === binding.operationId && row.resource_type === binding.resourceType &&
        row.target_ref === binding.targetRef && row.original_task_id === binding.originalTaskId &&
        row.request_digest === binding.requestDigest &&
        row.binding_digest === binding.bindingDigest && row.source_ref === binding.sourceRef;
      if (!matches) return Object.freeze({ ok: false, code: "CURSOR_INVALID", reason: "CURSOR_BINDING_MISMATCH" });
      if (row.expired === true) {
        await client.query(
          "UPDATE kratt_jackbot_ingestion_cursors SET state='CURSOR_EXPIRED', lease_owner=NULL, lease_token=NULL, lease_until=NULL, updated_at=clock_timestamp() WHERE cursor_hash=$1",
          [cursorHash(cursorRef)],
        );
        return Object.freeze({ ok: false, code: "CURSOR_EXPIRED", reason: "CURSOR_TTL_EXPIRED" });
      }
      if (TERMINAL_CURSOR_STATES.has(row.state)) {
        return Object.freeze({ ok: false, code: row.state === "CURSOR_COMPLETED" ? "CURSOR_COMPLETED" : row.state,
          reason: "CURSOR_NOT_RESUMABLE" });
      }
      if (row.lease_active === true) {
        return Object.freeze({ ok: false, code: "CURSOR_BLOCKED", reason: "CURSOR_LEASE_HELD" });
      }
      const fence = Number(row.fencing_token) + 1;
      const until = new Date(Date.parse(iso(clock())) + leaseMs).toISOString();
      const updated = await client.query(
        "UPDATE kratt_jackbot_ingestion_cursors SET state='CURSOR_ACTIVE', lease_owner=$2, lease_token=$3, lease_until=$4, fencing_token=$5, updated_at=clock_timestamp() WHERE cursor_hash=$1 RETURNING *",
        [cursorHash(cursorRef), workerId, token, until, fence],
      );
      return Object.freeze({
        ok: true,
        cursor: cursorView(updated.rows[0]),
        leaseToken: token,
        fencingToken: fence,
      });
    });
  }

  async function commitPage({
    cursorRef, workerId, leaseToken, fencingToken, page, nextPage,
    pageRequestDigest, responseDigest, resultRef, evidenceRef, observedAt,
  } = {}) {
    assertCursorRef(cursorRef);
    if (!ID.test(workerId ?? "") || typeof leaseToken !== "string" || !/^jackbot-cursor-lease:[0-9a-f-]{36}$/.test(leaseToken) ||
        !Number.isSafeInteger(fencingToken) || fencingToken < 0 ||
        !Number.isSafeInteger(page) || page < 1 || page > 100_000 ||
        (nextPage !== null && (!Number.isSafeInteger(nextPage) || nextPage <= page || nextPage > 100_000)) ||
        !DIGEST.test(pageRequestDigest ?? "") || !DIGEST.test(responseDigest ?? "") ||
        !REF.test(resultRef ?? "") || !REF.test(evidenceRef ?? "") || !validIso(observedAt)) {
      throw new TypeError("JACKBOT_CURSOR_PAGE_COMMIT_INVALID");
    }
    const now = iso(clock());
    return transaction(pool, async client => {
      const selected = await client.query(
        "SELECT *, expires_at <= clock_timestamp() AS expired, (lease_until > clock_timestamp()) AS lease_active FROM kratt_jackbot_ingestion_cursors WHERE cursor_hash=$1 FOR UPDATE",
        [cursorHash(cursorRef)],
      );
      const row = selected.rows?.[0];
      if (!row) return Object.freeze({ ok: false, reason: "CURSOR_INVALID" });
      if (row.expired === true) {
        await client.query(
          "UPDATE kratt_jackbot_ingestion_cursors SET state='CURSOR_EXPIRED',lease_owner=NULL,lease_token=NULL,lease_until=NULL,updated_at=clock_timestamp() WHERE cursor_hash=$1",
          [cursorHash(cursorRef)],
        );
        return Object.freeze({ ok: false, reason: "CURSOR_EXPIRED" });
      }
      const leaseValid = row.state === "CURSOR_ACTIVE" || row.state === "CURSOR_ADVANCED";
      if (!leaseValid || row.lease_owner !== workerId || row.lease_token !== leaseToken ||
          Number(row.fencing_token) !== fencingToken || row.lease_active !== true) {
        return Object.freeze({ ok: false, reason: "CURSOR_LEASE_LOST" });
      }
      const already = await client.query(
        "SELECT page_request_digest,response_digest,result_ref,evidence_ref FROM kratt_jackbot_ingestion_pages WHERE cursor_hash=$1 AND page_number=$2",
        [cursorHash(cursorRef), page],
      );
      if (already.rowCount === 1) {
        const prior = already.rows[0];
        const duplicate = prior.page_request_digest === pageRequestDigest &&
          prior.response_digest === responseDigest && prior.result_ref === resultRef &&
          prior.evidence_ref === evidenceRef;
        return Object.freeze({ ok: duplicate, duplicate, reason: duplicate ? "PAGE_ALREADY_COMMITTED" : "PAGE_IDEMPOTENCY_CONFLICT" });
      }
      if (Number(row.current_page) !== page) {
        return Object.freeze({ ok: false, reason: "CURSOR_PAGE_CHECKPOINT_MISMATCH" });
      }
      await client.query(
        "INSERT INTO kratt_jackbot_ingestion_pages (cursor_hash,page_number,page_request_digest,response_digest,result_ref,evidence_ref,observed_at,next_page) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)",
        [cursorHash(cursorRef), page, pageRequestDigest, responseDigest, resultRef, evidenceRef, observedAt, nextPage],
      );
      const complete = nextPage === null;
      await client.query(
        "UPDATE kratt_jackbot_ingestion_cursors SET state=$2,current_page=$3,previous_evidence_ref=$4,previous_result_ref=$5,updated_at=$6,lease_owner=$7,lease_token=$8,lease_until=$9 WHERE cursor_hash=$1",
        [cursorHash(cursorRef), complete ? "CURSOR_COMPLETED" : "CURSOR_ADVANCED",
          complete ? page : nextPage, evidenceRef, resultRef, now,
          complete ? null : workerId, complete ? null : leaseToken, complete ? null : row.lease_until],
      );
      const evidenceExpiresAt = new Date(Date.parse(observedAt) + evidenceTtlMs).toISOString();
      await client.query(
        "INSERT INTO kratt_jackbot_source_freshness (source_ref,provider,account_ref,target_ref,operation_id,last_successful_request_at,last_successful_page_at,last_complete_ingestion_at,last_failed_at,last_evidence_ref,cursor_hash,active_cursor_ref,freshness_threshold_ms,next_poll_at,last_error_code,evidence_expires_at,pagination_complete,enabled,updated_at) VALUES ($1,$2,$3,$4,$5,$6,$6,$7,NULL,$8,$9,$10,$11,NULL,NULL,$12,$13,TRUE,$14) ON CONFLICT (source_ref) DO UPDATE SET provider=EXCLUDED.provider,account_ref=EXCLUDED.account_ref,target_ref=EXCLUDED.target_ref,operation_id=EXCLUDED.operation_id,last_successful_request_at=EXCLUDED.last_successful_request_at,last_successful_page_at=EXCLUDED.last_successful_page_at,last_complete_ingestion_at=COALESCE(EXCLUDED.last_complete_ingestion_at,kratt_jackbot_source_freshness.last_complete_ingestion_at),last_failed_at=NULL,last_evidence_ref=EXCLUDED.last_evidence_ref,cursor_hash=EXCLUDED.cursor_hash,active_cursor_ref=EXCLUDED.active_cursor_ref,freshness_threshold_ms=EXCLUDED.freshness_threshold_ms,evidence_expires_at=EXCLUDED.evidence_expires_at,pagination_complete=EXCLUDED.pagination_complete,last_error_code=NULL,updated_at=EXCLUDED.updated_at",
        [row.source_ref,row.provider,row.account_ref,row.target_ref,row.operation_id,
          observedAt,complete?observedAt:null,evidenceRef,complete?null:cursorHash(cursorRef),
          complete?null:cursorRef,Number(row.freshness_threshold_ms??300000),
          evidenceExpiresAt,complete,now],
      );
      return Object.freeze({
        ok: true,
        duplicate: false,
        state: complete ? "CURSOR_COMPLETED" : "CURSOR_ADVANCED",
        nextPage,
        sourceFreshness: complete ? "FRESH" : "AGING",
      });
    });
  }

  async function releaseCursor({ cursorRef, workerId, leaseToken, fencingToken, state = "CURSOR_RETRYABLE", errorCode = null } = {}) {
    assertCursorRef(cursorRef);
    if (!ID.test(workerId ?? "") || typeof leaseToken !== "string" ||
        !Number.isSafeInteger(fencingToken) || fencingToken < 0 ||
        !["CURSOR_RETRYABLE", "CURSOR_ADVANCED", "CURSOR_BLOCKED"].includes(state) ||
        (errorCode !== null && !ERROR_CODE.test(errorCode))) {
      throw new TypeError("JACKBOT_CURSOR_RELEASE_INVALID");
    }
    return transaction(pool, async client => {
      const result = await client.query(
        "UPDATE kratt_jackbot_ingestion_cursors SET state=$5,lease_owner=NULL,lease_token=NULL,lease_until=NULL,updated_at=clock_timestamp() WHERE cursor_hash=$1 AND lease_owner=$2 AND lease_token=$3 AND fencing_token=$4 AND state IN ('CURSOR_ACTIVE','CURSOR_ADVANCED') RETURNING cursor_hash",
        [cursorHash(cursorRef), workerId, leaseToken, fencingToken, state],
      );
      if (result.rowCount !== 1) return Object.freeze({ ok: false, reason: "CURSOR_LEASE_LOST" });
      if (errorCode !== null) {
        await client.query(
          "UPDATE kratt_jackbot_source_freshness SET last_failed_at=clock_timestamp(),last_error_code=$2,updated_at=clock_timestamp() WHERE source_ref=(SELECT source_ref FROM kratt_jackbot_ingestion_cursors WHERE cursor_hash=$1)",
          [cursorHash(cursorRef), errorCode],
        );
      }
      return Object.freeze({ ok: true, state });
    });
  }

  async function revokeCursor({ cursorRef, principalRef } = {}) {
    assertCursorRef(cursorRef);
    if (!ID.test(principalRef ?? "")) throw new TypeError("JACKBOT_CURSOR_PRINCIPAL_INVALID");
    const result = await pool.query(
      "UPDATE kratt_jackbot_ingestion_cursors SET state='CURSOR_BLOCKED',lease_owner=NULL,lease_token=NULL,lease_until=NULL,updated_at=clock_timestamp() WHERE cursor_hash=$1 AND principal_ref=$2 AND state NOT IN ('CURSOR_COMPLETED','CURSOR_EXPIRED','CURSOR_INVALID') RETURNING cursor_hash",
      [cursorHash(cursorRef), principalRef],
    );
    return Object.freeze({ ok: result.rowCount === 1, reason: result.rowCount === 1 ? "CURSOR_REVOKED" : "CURSOR_NOT_REVOKED" });
  }

  async function invalidateCursor({ cursorRef, principalRef } = {}) {
    assertCursorRef(cursorRef);
    if (!ID.test(principalRef ?? "")) throw new TypeError("JACKBOT_CURSOR_PRINCIPAL_INVALID");
    const result = await pool.query(
      "UPDATE kratt_jackbot_ingestion_cursors SET state='CURSOR_INVALID',lease_owner=NULL,lease_token=NULL,lease_until=NULL,updated_at=clock_timestamp() WHERE cursor_hash=$1 AND principal_ref=$2 AND state NOT IN ('CURSOR_COMPLETED','CURSOR_EXPIRED','CURSOR_BLOCKED') RETURNING cursor_hash",
      [cursorHash(cursorRef), principalRef],
    );
    return Object.freeze({
      ok: result.rowCount === 1,
      reason: result.rowCount === 1 ? "CURSOR_INVALIDATED" : "CURSOR_NOT_INVALIDATED",
    });
  }

  async function getCursor({ cursorRef, principalRef } = {}) {
    assertCursorRef(cursorRef);
    if (principalRef !== undefined && !ID.test(principalRef)) throw new TypeError("JACKBOT_CURSOR_PRINCIPAL_INVALID");
    const result = await pool.query(
      "SELECT * FROM kratt_jackbot_ingestion_cursors WHERE cursor_hash=$1 AND ($2::text IS NULL OR principal_ref=$2)",
      [cursorHash(cursorRef), principalRef ?? null],
    );
    if (result.rowCount !== 1) return null;
    return cursorView(result.rows[0]);
  }

  async function getSourceFreshness({ sourceRef } = {}) {
    if (!REF.test(sourceRef ?? "")) throw new TypeError("JACKBOT_SOURCE_REFERENCE_INVALID");
    const result = await pool.query(
      "SELECT * FROM kratt_jackbot_source_freshness WHERE source_ref=$1",
      [sourceRef],
    );
    if (result.rowCount !== 1) {
      return Object.freeze({ sourceRef, state: "UNKNOWN", reason: "SOURCE_NEVER_POLLED", verificationLevel: "CODE_PRESENT" });
    }
    const row = result.rows[0];
    return Object.freeze({
      sourceRef,
      ...evaluateJackbotSourceFreshness(row, clock()),
      provider: row.provider,
      accountRef: row.account_ref,
      targetRef: row.target_ref,
      operationId: row.operation_id,
      lastSuccessfulRequestAt: row.last_successful_request_at ? iso(row.last_successful_request_at) : null,
      lastSuccessfulPageAt: row.last_successful_page_at ? iso(row.last_successful_page_at) : null,
      lastCompleteIngestionAt: row.last_complete_ingestion_at ? iso(row.last_complete_ingestion_at) : null,
      lastFailedAt: row.last_failed_at ? iso(row.last_failed_at) : null,
      evidenceRef: row.last_evidence_ref,
      paginationComplete: row.pagination_complete === true,
      cursorHash: row.cursor_hash,
      hasContinuation: typeof row.active_cursor_ref === "string",
      nextPollAt: row.next_poll_at ? iso(row.next_poll_at) : null,
      lastErrorCode: row.last_error_code,
      verificationLevel: "PERSISTED_NOT_EXTERNALLY_VERIFIED",
    });
  }

  async function setSourceEnabled({ sourceRef, enabled } = {}) {
    if (!REF.test(sourceRef ?? "") || typeof enabled !== "boolean") throw new TypeError("JACKBOT_SOURCE_ENABLEMENT_INVALID");
    const result = await pool.query(
      "UPDATE kratt_jackbot_source_freshness SET enabled=$2,updated_at=clock_timestamp() WHERE source_ref=$1 RETURNING source_ref",
      [sourceRef, enabled],
    );
    return Object.freeze({ ok: result.rowCount === 1, enabled });
  }

  async function recordSourceFailure({ binding: input, errorCode } = {}) {
    const binding = normalizeBinding(input);
    if (!ERROR_CODE.test(errorCode ?? "")) throw new TypeError("JACKBOT_SOURCE_ERROR_CODE_INVALID");
    await pool.query(
      "INSERT INTO kratt_jackbot_source_freshness (source_ref,provider,account_ref,target_ref,operation_id,last_failed_at,last_error_code,freshness_threshold_ms,pagination_complete,enabled,updated_at) VALUES ($1,$2,$3,$4,$5,clock_timestamp(),$6,$7,FALSE,TRUE,clock_timestamp()) ON CONFLICT (source_ref) DO UPDATE SET last_failed_at=clock_timestamp(),last_error_code=EXCLUDED.last_error_code,updated_at=clock_timestamp()",
      [binding.sourceRef, binding.provider, binding.accountRef, binding.targetRef,
        binding.operationId, errorCode, binding.freshnessThresholdMs],
    );
    return Object.freeze({ ok: true, state: "UNAVAILABLE", errorCode });
  }

  return Object.freeze({
    createCursor,
    findResumableCursor,
    acquireCursor,
    commitPage,
    releaseCursor,
    revokeCursor,
    invalidateCursor,
    getCursor,
    getSourceFreshness,
    setSourceEnabled,
    recordSourceFailure,
  });
}

export { CURSOR_STATES, FRESHNESS_STATES, evaluateJackbotSourceFreshness };
