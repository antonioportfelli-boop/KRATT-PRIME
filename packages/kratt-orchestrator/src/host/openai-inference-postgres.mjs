import { randomUUID } from "node:crypto";
import { digestCanonicalRequest } from "../../../kratt-core/src/canonical-request.mjs";
import { createPostgresOutboxStore } from "../../../kratt-core/src/postgres-outbox-store.mjs";
import { createOutboxWorker } from "../../../kratt-core/src/outbox-worker.mjs";
import { createGovernedOpenAIInferenceAdapter } from "../adapters/openai-governed-inference.mjs";

const id = value => typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,191}$/.test(value);
const digest = value => typeof value === "string" && /^sha256:[a-f0-9]{64}$/.test(value);
const amount = value => typeof value === "string" && /^(0|[1-9][0-9]{0,37})$/.test(value);
const denial = Object.freeze({status: "DENIED"});
const required = ["loadInput", "authorizeInference", "resolveCredential", "confirmAuthorization",
  "reserveWorstCase", "quoteUsage", "blockPricing", "settleUsage", "recordEvidence", "holdReservation", "appendEvent", "authorizeReconciliation", "resolveReconciliation"];

// DENIED always rolls back, even if a port wrote before discovering the denial.
async function transaction(pool, work) {
  const client = await pool.connect();
  let releaseError;
  try {
    await client.query("BEGIN");
    const value = await work(client);
    await client.query(value === denial ? "ROLLBACK" : "COMMIT");
    return value;
  } catch (error) {
    try { await client.query("ROLLBACK"); } catch (rollbackError) { releaseError = rollbackError; }
    throw error;
  } finally { client.release(releaseError); }
}

const activeLease = `outbox_id=$1 AND status='LEASED' AND lease_token=$2
  AND lease_owner=$3 AND lease_until>clock_timestamp() AND provider='openai'`;
const leaseArgs = b => [b.outboxId, b.leaseToken, b.workerId];
const checkOne = result => { if (result.rowCount !== 1) throw new Error("OPENAI_FENCE_LOST"); };

async function lockTask(client, taskId) {
  // Same lock order as reserveAuthorizedIntent and cancelTask.
  await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [taskId]);
}

function attempt(row) {
  return Object.freeze({
    outboxId: row.outbox_id, taskId: row.payload.task.task_id, taskDigest: "sha256:" + row.idempotency_key.slice(-64),
    idempotencyKey: row.idempotency_key, correlationId: row.correlation_id,
    principalRef: row.payload.task.actor, model: row.payload.task.constraints.model,
    accountRef: row.inference_account_ref, authorizationRef: row.inference_authorization_ref,
    reservationId: row.inference_reservation_ref, priceSnapshotRef: row.inference_price_ref,
    requestDigest: row.inference_request_digest, clientRequestId: row.inference_client_request_id,
    providerRequestId: row.inference_provider_request_id
  });
}

/** Compose on the server only. Transactional authorities must use the supplied pg client. */
export function createPostgresOpenAIInferenceHost({pool, authorities = {}, enabled = false, limits,
  fetchImpl, timeoutMs, maxResponseBytes, workerActorId} = {}) {
  const base = createPostgresOutboxStore(pool, {claimProvider: "openai"});
  if (enabled === false) {
    // No lease acquisition via the disabled host, including direct store calls.
    const disabledStore = Object.freeze({...base,
      async claimOutbox() { return []; },
      async claimOutboxById() { return null; }});
    return Object.freeze({store: disabledStore, adapter: createGovernedOpenAIInferenceAdapter(),
      createWorker() { throw new Error("OPENAI_INFERENCE_DISABLED"); }});
  }
  if (enabled !== true || !id(workerActorId) || required.some(name => typeof authorities[name] !== "function"))
    throw new TypeError("OPENAI_TRANSACTION_AUTHORITIES_REQUIRED");
  const ports = Object.fromEntries(required.map(name => [name, authorities[name].bind(authorities)]));

  async function reserveAndClaim(binding) {
    return transaction(pool, async client => {
      await lockTask(client, binding.taskId);
      const row = (await client.query(`SELECT * FROM kratt_dispatch_outbox WHERE ${activeLease} FOR UPDATE`,
        leaseArgs(binding))).rows[0];
      if (!row || row.idempotency_key !== binding.idempotencyKey || row.correlation_id !== binding.correlationId)
        return denial;
      if (row.inference_client_request_id) return {status: "REPLAY"};
      if (!await base.verifyOutboxIntent({...binding, requestDigest: binding.taskDigest}, client) ||
          await ports.confirmAuthorization(client, binding) !== true) return denial;
      const reservation = await ports.reserveWorstCase(client, binding);
      if (reservation?.status === "DENIED") return denial;
      if (reservation?.status !== "RESERVED" || !id(reservation.reservationId) || !id(reservation.priceSnapshotRef))
        throw new Error("OPENAI_RESERVATION_INVALID");
      checkOne(await client.query(`UPDATE kratt_dispatch_outbox SET inference_client_request_id=$4,
        inference_claim_lease=$2, inference_request_digest=$5, inference_reservation_ref=$6, inference_price_ref=$7,
        inference_account_ref=$8, inference_authorization_ref=$9, inference_claimed_at=clock_timestamp(),
        inference_state='CLAIMED' WHERE ${activeLease} AND inference_client_request_id IS NULL`,
        [...leaseArgs(binding), binding.clientRequestId, binding.requestDigest, reservation.reservationId,
          reservation.priceSnapshotRef, binding.accountRef, binding.authorizationRef]));
      return {status: "CLAIMED", clientRequestId: binding.clientRequestId, requestDigest: binding.requestDigest,
        idempotencyKey: binding.idempotencyKey, reservationId: reservation.reservationId};
    });
  }

  // A parked row keeps its original reservation and fence. Only the privileged reconciliation
  // entry point can close it. All authority writes and the JACKBOT event share this transaction.
  async function quarantine(client, row, state, providerRequestId, expiredRecovery = false) {
    const bound = {...attempt(row), providerRequestId: providerRequestId ?? row.inference_provider_request_id};
    if (await ports.holdReservation(client, {binding: bound, state}) !== true)
      throw new Error("OPENAI_HOLD_UNCONFIRMED");
    if (await ports.appendEvent(client, {type: "ai.inference.reconciliation-required", ...bound, state}) !== true)
      throw new Error("OPENAI_EVENT_UNCONFIRMED");
    checkOne(await client.query(`UPDATE kratt_dispatch_outbox SET inference_state=$3,
      inference_provider_request_id=$4, status='DEAD', last_error_code=$3,
      lease_owner=NULL, lease_token=NULL, lease_until=NULL, updated_at=clock_timestamp()
      WHERE outbox_id=$1 AND inference_client_request_id=$2 AND inference_state='CLAIMED'
        AND CASE WHEN $6 THEN (status IN ('PENDING','DEAD') OR status='LEASED' AND lease_until<=clock_timestamp())
          ELSE status='LEASED' AND lease_token=$5 AND lease_until>clock_timestamp() END`,
      [bound.outboxId, bound.clientRequestId, state, bound.providerRequestId, row.lease_token, expiredRecovery]));
  }

  async function markUncertain({binding, providerRequestId}) {
    return transaction(pool, async client => {
      const row = (await client.query(`SELECT * FROM kratt_dispatch_outbox
        WHERE ${activeLease} AND inference_client_request_id=$4 AND inference_state='CLAIMED' FOR UPDATE`,
        [...leaseArgs(binding), binding.clientRequestId])).rows[0];
      if (row) await quarantine(client, row, "UNCERTAIN", providerRequestId);
    });
  }

  async function finish(client, row, leaseToken, success, receiptDigest) {
    const result = await base.finishOutboxInTransaction(client, {
      outboxId: row.outbox_id, leaseToken, actorId: workerActorId, taskId: row.payload.task.task_id,
      outcome: success ? {status: "COMPLETED"} : {status: "FAILED", audit_result: {code: "OPENAI_RELEASED_NO_CHARGE"}}
    }, receiptDigest);
    if (!result.ok) throw new Error("OPENAI_FINAL_LEASE_LOST");
    return result.durable_receipt;
  }

  async function commitVerifiedOutcome({binding, result, providerRequestId}) {
    return transaction(pool, async client => {
      await lockTask(client, binding.taskId);
      const row = (await client.query(`SELECT * FROM kratt_dispatch_outbox WHERE ${activeLease}
        AND inference_client_request_id=$4 AND inference_reservation_ref=$5 AND inference_state='CLAIMED'
        AND inference_request_digest=$6 AND inference_claim_lease=$2 FOR UPDATE`,
        [...leaseArgs(binding), binding.clientRequestId, binding.reservationId, binding.requestDigest])).rows[0];
      if (!row || !await base.verifyOutboxIntent({...binding, requestDigest: binding.taskDigest}, client))
        throw new Error("OPENAI_FINAL_LEASE_LOST");
      const value = {binding: {...binding, priceSnapshotRef: row.inference_price_ref}, result, providerRequestId};
      const quote = await ports.quoteUsage(client, value);
      if (quote?.priceSnapshotRef !== row.inference_price_ref || quote.reservationId !== binding.reservationId ||
          !amount(quote.actualMicrounits) || !amount(quote.reservedMicrounits))
        throw new Error("OPENAI_PRICE_UNCONFIRMED");
      if (BigInt(quote.actualMicrounits) > BigInt(quote.reservedMicrounits) ||
          result.usage.inputTokens > binding.inputTokenCeiling) {
        if (await ports.blockPricing(client, {binding: value.binding, quote}) !== true)
          throw new Error("OPENAI_BREAKER_UNCONFIRMED");
        await quarantine(client, row, "SETTLEMENT_ANOMALY", providerRequestId);
        return {status: "SETTLEMENT_ANOMALY"};
      }
      const settlement = await ports.settleUsage(client, {...value, quote});
      if (settlement?.status !== "SETTLED" || settlement.reservationId !== binding.reservationId ||
          settlement.settledMicrounits !== quote.actualMicrounits) throw new Error("OPENAI_SETTLEMENT_UNCONFIRMED");
      const evidence = Object.freeze({
        schema: "3xtrinity.ai-inference-receipt/v1", provider: "openai", operation: "responses.create",
        principalRef: binding.principalRef, accountRef: binding.accountRef, outboxRef: binding.outboxId,
        authorizationRef: binding.authorizationRef, reservationRef: binding.reservationId,
        taskDigest: binding.taskDigest, requestDigest: binding.requestDigest, responseDigest: result.responseDigest,
        clientRequestId: binding.clientRequestId, providerRequestId, providerResponseId: result.responseId,
        modelRevision: result.model, inputTokens: result.usage.inputTokens, outputTokens: result.usage.outputTokens,
        priceSnapshotRef: row.inference_price_ref, reservedMicrounits: quote.reservedMicrounits,
        settledMicrounits: settlement.settledMicrounits, store: false,
        verifiedAt: (await client.query("SELECT clock_timestamp() AS at")).rows[0].at.toISOString()
      });
      const receiptDigest = digestCanonicalRequest(evidence).digest;
      const receipt = await ports.recordEvidence(client, {...value, settlement, evidence, receiptDigest});
      if (receipt?.status !== "VERIFIED" || receipt.receiptDigest !== receiptDigest ||
          receipt.requestDigest !== binding.requestDigest || receipt.responseDigest !== result.responseDigest ||
          receipt.clientRequestId !== binding.clientRequestId || receipt.reservationId !== binding.reservationId)
        throw new Error("OPENAI_EVIDENCE_MISMATCH");
      if (await ports.appendEvent(client, {type: "ai.inference.verified", ...attempt(row),
        providerRequestId, providerResponseId: result.responseId, receiptDigest: receipt.receiptDigest}) !== true)
        throw new Error("OPENAI_EVENT_UNCONFIRMED");
      const auditDigest = await finish(client, row, binding.leaseToken, true, receipt.receiptDigest);
      checkOne(await client.query(`UPDATE kratt_dispatch_outbox SET inference_state='VERIFIED',
        inference_receipt_digest=$3, inference_audit_digest=$4, inference_provider_request_id=$5
        WHERE outbox_id=$1 AND inference_client_request_id=$2 AND status='DONE' AND inference_state='CLAIMED'`,
        [binding.outboxId, binding.clientRequestId, receipt.receiptDigest, auditDigest, providerRequestId]));
      return receipt;
    });
  }

  // The worker acknowledges the atomic finish. If its predecessor crashed, park the
  // fenced item under the replacement worker's current lease, even on a preflight failure.
  async function finishOutbox(args) {
    return transaction(pool, async client => {
      const row = (await client.query("SELECT * FROM kratt_dispatch_outbox WHERE outbox_id=$1 FOR UPDATE",
        [args.outboxId])).rows[0];
      if (!row?.inference_client_request_id) {
        const result = await base.finishOutboxInTransaction(client, args);
        return result;
      }
      if (row.inference_claim_lease === args.leaseToken && row.inference_state === "VERIFIED")
        return {ok: true, recorded_status: "COMPLETED", durable_receipt: row.inference_audit_digest};
      if (row.inference_claim_lease === args.leaseToken &&
          ["UNCERTAIN", "SETTLEMENT_ANOMALY"].includes(row.inference_state))
        return {ok: true};
      if (row.inference_claim_lease === args.leaseToken && row.inference_state === "CLAIMED" &&
          args.outcome?.audit_result?.code === "OPENAI_RESERVATION_OR_REPLAY_DENIED") return {ok: false, reason: "ATTEMPT_IN_PROGRESS"};
      const lease = await client.query(`SELECT 1 FROM kratt_dispatch_outbox WHERE outbox_id=$1 AND status='LEASED'
        AND lease_token=$2 AND lease_until>clock_timestamp() AND inference_state='CLAIMED'`, [args.outboxId, args.leaseToken]);
      if (lease.rowCount !== 1) return {ok: false, reason: "LEASE_LOST"};
      await quarantine(client, row, "UNCERTAIN", null);
      return {ok: true};
    });
  }

  // Operator entry only. resolveReconciliation must verify external proof, authorize the
  // principal and settle/release on this client. Timeout alone cannot prove absence.
  async function reconcile({outboxId, principalRef, proofRef} = {}) {
    if (![outboxId, principalRef, proofRef].every(id)) return denial;
    return transaction(pool, async client => {
      let row = (await client.query("SELECT *, lease_until<=clock_timestamp() AS expired FROM kratt_dispatch_outbox WHERE outbox_id=$1 FOR UPDATE", [outboxId])).rows[0];
      if (!row?.inference_client_request_id) return denial;
      if (await ports.authorizeReconciliation(client, {binding: attempt(row), principalRef, proofRef}) !== true) return denial;
      if (row.inference_reconciliation_ref === proofRef) {
        return {status: row.inference_state, receiptDigest: row.inference_receipt_digest};
      }
      if (row.inference_state === "CLAIMED" && (row.expired || ["PENDING","DEAD"].includes(row.status))) {
        await quarantine(client, row, "UNCERTAIN", null, true);
        row = {...row, status: "DEAD", inference_state: "UNCERTAIN"};
      }
      if (row.status !== "DEAD" || !["UNCERTAIN","SETTLEMENT_ANOMALY"].includes(row.inference_state)) return denial;
      const binding = attempt(row);
      const verdict = await ports.resolveReconciliation(client, {binding, principalRef, proofRef});
      if (!["VERIFIED","RELEASED_NO_CHARGE"].includes(verdict?.status) || verdict.proofRef !== proofRef ||
          verdict.clientRequestId !== binding.clientRequestId || verdict.reservationId !== binding.reservationId ||
          verdict.requestDigest !== binding.requestDigest || !digest(verdict.receiptDigest)) return denial;
      if (verdict.status === "VERIFIED" && (!id(verdict.providerResponseId) || !digest(verdict.responseDigest) ||
          (verdict.providerRequestId != null && !id(verdict.providerRequestId)))) return denial;
      if (await ports.appendEvent(client, {type: "ai.inference.reconciled", ...binding, proofRef,
        status: verdict.status, receiptDigest: verdict.receiptDigest}) !== true) throw new Error("OPENAI_EVENT_UNCONFIRMED");
      // This transaction holds the parked row. The temporary lease is never visible to a dispatcher.
      const token = randomUUID();
      checkOne(await client.query(`UPDATE kratt_dispatch_outbox SET status='LEASED', lease_owner=$2,
        lease_token=$3, lease_until=clock_timestamp()+interval '1 minute' WHERE outbox_id=$1 AND status='DEAD'`,
        [outboxId, workerActorId, token]));
      const audit = await finish(client, row, token, verdict.status === "VERIFIED", verdict.receiptDigest);
      checkOne(await client.query(`UPDATE kratt_dispatch_outbox SET inference_state=$2, inference_receipt_digest=$3,
        inference_audit_digest=$4, inference_reconciliation_ref=$5, last_error_code=$6,
        inference_provider_request_id=COALESCE($7,inference_provider_request_id) WHERE outbox_id=$1 AND status='DONE'`,
        [outboxId, verdict.status, verdict.receiptDigest, audit, proofRef,
          verdict.status === "VERIFIED" ? null : "OPENAI_RELEASED_NO_CHARGE", verdict.providerRequestId ?? null]));
      return {status: verdict.status, receiptDigest: verdict.receiptDigest};
    });
  }

  const adapter = createGovernedOpenAIInferenceAdapter({
    enabled, fetchImpl, limits, timeoutMs, maxResponseBytes, verifyOutboxIntent: base.verifyOutboxIntent,
    loadInput: ports.loadInput, authorizeInference: ports.authorizeInference, resolveCredential: ports.resolveCredential,
    reserveAndClaim, commitVerifiedOutcome, markUncertain
  });
  const store = Object.freeze({...base, finishOutbox});
  // The worker has exactly one provider and uses the same durable host's finish
  // path. No configuration or adapter selection comes from a task payload.
  function createWorker({workerId, maxAttempts = 8, telemetry} = {}) {
    if (!id(workerId) || !Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 32)
      throw new TypeError("OPENAI_WORKER_CONFIG_INVALID");
    return createOutboxWorker({store, adapters: Object.freeze({openai: adapter}),
      workerId, actorId: workerActorId, maxAttempts, telemetry});
  }
  return Object.freeze({store, adapter, reconcile, createWorker});
}
