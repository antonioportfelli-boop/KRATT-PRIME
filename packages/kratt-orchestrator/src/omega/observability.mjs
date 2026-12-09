import { hrtime } from 'node:process';

/**
 * OMEGA's local evidence stages. Stage names are fixed to keep payloads, identities,
 * correlation IDs and arbitrary labels out of receipts.
 */
export const OMEGA_STAGES = Object.freeze([
  'INTAKE', 'CONTRACT', 'POLICY', 'AUTHORIZATION', 'ADMISSION', 'FRESHNESS',
  'CONFIDENCE', 'IMPACT', 'TRIAGE', 'FORECAST', 'PLAN', 'SIMULATION',
  'BUDGET', 'COMPUTE', 'ROUTING',
  'PROVIDER', 'VERIFICATION', 'EVIDENCE', 'LEDGER', 'JOURNAL', 'MEMBERSHIP',
  'REPLAY', 'RECOVERY', 'CANCELLATION', 'RECONCILIATION', 'RETENTION', 'ARCHIVE',
  'OBSERVABILITY', 'FINALIZE',
]);
export const OMEGA_OUTCOMES = Object.freeze(['PASS', 'DENY', 'BLOCKED', 'FAILED']);
export const OMEGA_TRACE_MAX_STAGES = 32;

const stages = new Set(OMEGA_STAGES);
const outcomes = new Set(OMEGA_OUTCOMES);
const operationCompleted = () => 'PASS';
const maxDuration = BigInt(Number.MAX_SAFE_INTEGER);

function durationNs(end, start) {
  const diff = end - start;
  if (diff < 0n || diff > maxDuration) throw new Error('OMEGA_TRACE_CLOCK_RANGE');
  return Number(diff);
}

/**
 * A sequential in-process recorder for one offline scenario. Measurements never
 * authorize operations or constitute authentication, throughput or production evidence.
 * The default PASS describes only a completed callback; classify domain denials explicitly.
 */
export function createOmegaTrace() {
  const started = hrtime.bigint();
  const observed = [];
  let busy = false;
  let receipt;

  async function measure(stage, perform, classify = operationCompleted) {
    if (receipt) throw new Error('OMEGA_TRACE_SEALED');
    if (busy) throw new Error('OMEGA_TRACE_BUSY');
    if (!stages.has(stage) || typeof perform !== 'function' || typeof classify !== 'function') {
      throw new Error('OMEGA_TRACE_INVALID_STAGE');
    }
    if (observed.length >= OMEGA_TRACE_MAX_STAGES) throw new Error('OMEGA_TRACE_LIMIT');

    busy = true;
    const start = hrtime.bigint();
    let outcome = 'FAILED';
    try {
      let result;
      try {
        result = await perform();
      } catch {
        // The callback error can carry user data, causes, credentials or paths.
        throw new Error('OMEGA_TRACE_OPERATION_FAILED');
      }
      let reported;
      try {
        reported = await classify(result);
      } catch {
        throw new Error('OMEGA_TRACE_CLASSIFICATION_FAILED');
      }
      if (!outcomes.has(reported)) throw new Error('OMEGA_TRACE_INVALID_OUTCOME');
      outcome = reported;
      return result;
    } finally {
      busy = false;
      observed.push(Object.freeze({ stage, outcome, durationNs: durationNs(hrtime.bigint(), start) }));
    }
  }

  function seal() {
    if (busy) throw new Error('OMEGA_TRACE_BUSY');
    if (receipt) return receipt;
    const counts = { PASS: 0, DENY: 0, BLOCKED: 0, FAILED: 0 };
    for (const step of observed) counts[step.outcome]++;
    receipt = Object.freeze({
      schema: 'kratt.omega.observability.v1',
      scope: 'OFFLINE_PROCESS',
      stages: Object.freeze([...observed]),
      elapsedNs: durationNs(hrtime.bigint(), started),
      counts: Object.freeze(counts),
    });
    return receipt;
  }

  return Object.freeze({ measure, seal });
}
