import { types } from 'node:util';
import { digest, exact, isId } from '../../../kratt-core/src/sovereign-cia-trust.mjs';
import { planJackbotWork } from './jackbot-work-plan.mjs';
import { compareDecisions, computeStability } from './relativity/core.mjs';

export const IDEA_SCHEMA = 'kratt-five-five-idea/v1';
const BASELINE = 'BASELINE_NO_CHANGE';
const costs = ['timeMs', 'complexity', 'resources'];
const benefits = ['goalAlignment', 'reliability'];
const metrics = [...benefits, ...costs];
const inputKeys = ['schema', 'objective', 'baseline', 'candidates'];
const profileKeys = ['id', 'version', 'weights', 'minimumGoalAlignment', 'minimumReliability', 'maximumCosts'];
const maxCandidates = 32;

function requireValue(condition, reason) {
  if (!condition) throw new TypeError('FIVE_FIVE_' + reason);
}

function bounded(value, min, max) {
  requireValue(Number.isFinite(value) && value >= min && value <= max, 'NUMBER');
  return value === 0 ? 0 : value;
}

function parse(text) {
  requireValue(typeof text === 'string' && text.length <= 24_576 &&
    Buffer.byteLength(text) <= 24_576, 'INPUT_SIZE');
  return JSON.parse(text);
}

// Objective units belong to the selected, versioned objective. The kernel
// has no implicit conversion between seconds, cost, and completed work.
const units = Object.freeze({
  achievement: ['objective/s', 's', 'objective'],
  throughput: ['objective', 's', 'objective/s'],
  timeRequired: ['objective', 'objective/s', 's'],
  resourceRequired: ['objective', 'objective/resource', 'resource'],
  resourceEfficiency: ['objective', 'resource', 'objective/resource'],
  speedup: ['s', 's', 'ratio'],
  timeSaving: ['s', 's', 's'],
  relativeTimeSaving: ['s', 's', 'ratio'],
  breakEvenRuns: ['cost', 'cost/run', 'run'],
  amdahl: ['ratio', 'worker', 'ratio'],
});

export function objectiveMath(operation, first, second) {
  requireValue(typeof operation === 'string' && Object.hasOwn(units, operation), 'UNKNOWN_OPERATION');
  const [left, right, unit] = units[operation];
  const a = readQuantity(first, left, 0);
  const b = readQuantity(second, right, operation === 'breakEvenRuns' ? -1e12 : 0);
  return { value: calculate(operation, a, b), unit };
}

function readQuantity(amount, unit, min) {
  requireValue(!types.isProxy(amount) && exact(amount, ['value', 'unit']) && amount.unit === unit, 'UNIT');
  return bounded(amount.value, min, 1e12);
}

// Interpret the canonical decimal representation of the bounded Number input.
function decimalParts(value) {
  const [mantissa, exponent = '0'] = value.toString().split('e');
  const [integer, fraction = ''] = mantissa.split('.');
  return [BigInt(integer + fraction), Number(exponent) - fraction.length];
}

function calculate(operation, a, b) {
  const divisor = () => bounded(b, 1e-12, 1e12);
  switch (operation) {
    case 'achievement': return a * b;
    case 'throughput':
    case 'timeRequired':
    case 'resourceRequired':
    case 'resourceEfficiency':
    case 'speedup': return a / divisor();
    case 'timeSaving': return a - b;
    case 'relativeTimeSaving': return 1 - b / bounded(a, 1e-12, 1e12);
    case 'breakEvenRuns': {
      if (b <= 0) return null;
      const [cost, costExponent] = decimalParts(a);
      const [saving, savingExponent] = decimalParts(divisor());
      const shift = costExponent - savingExponent;
      const numerator = cost * 10n ** BigInt(Math.max(shift, 0));
      const denominator = saving * 10n ** BigInt(Math.max(-shift, 0));
      const runs = (numerator + denominator - 1n) / denominator;
      requireValue(runs <= BigInt(Number.MAX_SAFE_INTEGER), 'RUN_COUNT_RANGE');
      return Number(runs);
    }
    case 'amdahl':
      return 1 / (1 - bounded(a, 0, 1) + a / bounded(Number.isInteger(b) ? b : 0, 1, 128));
    default: throw new TypeError('FIVE_FIVE_UNKNOWN_OPERATION');
  }
}

function checkedMetrics(value) {
  requireValue(exact(value, metrics), 'METRICS');
  return Object.fromEntries(metrics.map(key => [key, benefits.includes(key)
    ? bounded(value[key], 0, 1) : bounded(value[key], 1e-6, 1e6)]));
}

function dominates(a, b) {
  return benefits.every(k => a[k] >= b[k]) && costs.every(k => a[k] <= b[k]) &&
    (benefits.some(k => a[k] > b[k]) || costs.some(k => a[k] < b[k]));
}

// Estimates only. No API accepts approval flags, takes a callback, or dispatches.
// Higher estimated utility cannot turn into measured evidence or authorization.
export function assessIdeaEstimates(text) {
  const input = parse(text);
  requireValue(exact(input, inputKeys) && input.schema === IDEA_SCHEMA, 'SCHEMA');
  const { objective, candidates } = input;
  requireValue(exact(objective, profileKeys) && isId(objective.id) &&
    Number.isSafeInteger(objective.version) && objective.version > 0 &&
    exact(objective.weights, costs) && exact(objective.maximumCosts, costs), 'PROFILE');
  const baseline = checkedMetrics(input.baseline);
  const minGoal = bounded(objective.minimumGoalAlignment, 0, 1);
  const minReliability = bounded(objective.minimumReliability, 0, 1);
  for (const k of costs) {
    bounded(objective.weights[k], 0, 8);
    bounded(objective.maximumCosts[k], 1e-6, 1e6);
  }
  requireValue(Array.isArray(candidates) && candidates.length <= maxCandidates, 'CANDIDATE_LIMIT');
  const seen = new Set([BASELINE]);
  const rows = [{ id: BASELINE, metrics: baseline }];
  for (const candidate of candidates) {
    requireValue(exact(candidate, ['id', 'metrics']) && isId(candidate.id) && !seen.has(candidate.id), 'CANDIDATE');
    seen.add(candidate.id);
    rows.push({ id: candidate.id, metrics: checkedMetrics(candidate.metrics) });
  }
  rows.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

  const evaluated = rows.map(({id, metrics: m}) => {
    const withinLimits = m.goalAlignment >= minGoal && m.reliability >= minReliability &&
      costs.every(k => m[k] <= objective.maximumCosts[k]);
    const score = withinLimits
      ? (m.goalAlignment * m.reliability) /
        costs.reduce((cost, k) => cost * (m[k] / baseline[k]) ** objective.weights[k], 1)
      : null;
    requireValue(score === null || Number.isFinite(score), 'SCORE_RANGE');
    return { id, metrics: m, score, withinEstimatedLimits: withinLimits };
  });
  const eligibleEstimates = evaluated.filter(row => row.withinEstimatedLimits);
  const frontier = eligibleEstimates.filter(a =>
    !eligibleEstimates.some(b => dominates(b.metrics, a.metrics)));
  const baselineScore = eligibleEstimates.find(a => a.id === BASELINE)?.score;
  // Discard ties with the baseline even when Pareto dominance removes it.
  const ranked = frontier.filter(x => x.id !== BASELINE &&
    (baselineScore === undefined || x.score > baselineScore))
    .sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const body = {
    schema: IDEA_SCHEMA, objective, normalization: baseline, evaluated,
    paretoFrontier: frontier.map(x => x.id),
    suggestion: ranked[0]?.id ?? (baselineScore === undefined ? null : BASELINE),
    scoreType: 'ESTIMATED_SCORE', status: 'INSUFFICIENT_VERIFIED_EVIDENCE',
    selectedCandidate: null, authority: 'NONE', dispatchAllowed: false,
  };
  return { ...body, receiptDigest: digest('five-five-estimate', body) };
}

// Recompute against the original inputs. A digest is an integrity check for
// deterministic replay, not a signature or a claim of independent verification.
export function replayIdeaEstimate(text, expectedDigest) {
  return assessIdeaEstimates(text).receiptDigest === expectedDigest;
}

// Same JACKBOT scheduling/critical-path implementation; do not synthesize
// compatibility, accepted edges, or proof from a timing projection.
export function projectIdeaWork(text) {
  return planJackbotWork(parse(text));
}

// Equal-weight counterfactuals over the same candidate measurements.
// This is sensitivity of estimates, not statistical confidence or evidence.
export function compareIdeaObjectives(text) {
  const input = parse(text);
  requireValue(exact(input, ['estimate', 'counterfactuals']) &&
    Array.isArray(input.counterfactuals) && input.counterfactuals.length >= 1 &&
    input.counterfactuals.length <= 16, 'COUNTERFACTUALS');
  const assess = estimate => assessIdeaEstimates(JSON.stringify(estimate));
  const base = assess(input.estimate);
  const contexts = [], seen = new Set();
  for (const row of input.counterfactuals) {
    requireValue(exact(row, ['id', 'objective']) && isId(row.id) && !seen.has(row.id), 'COUNTERFACTUAL');
    seen.add(row.id);
    const snapshot = assess({ ...input.estimate, objective: row.objective });
    requireValue(snapshot.objective.id === base.objective.id &&
      snapshot.objective.version === base.objective.version, 'OBJECTIVE_SCOPE');
    contexts.push({
      id: row.id, receiptDigest: snapshot.receiptDigest, suggestion: snapshot.suggestion,
      result: snapshot.suggestion === null ? 'NO_ESTIMATED_OPTION' : 'ESTIMATED_OPTION',
    });
  }
  contexts.sort((a,b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const noOptionContexts = contexts.filter(row => row.suggestion === null).length;
  const comparable = contexts.filter(row => row.suggestion !== null);
  const stability = base.suggestion === null ? null : computeStability(comparable.map(row => ({
    weight: 1, distance: compareDecisions(base.suggestion, row.suggestion),
  }))).stability;
  const body = {
    schema: 'kratt-five-five-sensitivity/v2', baselineReceipt: base.receiptDigest,
    baselineSuggestion: base.suggestion, contexts,
    evaluated: contexts.length, comparable: base.suggestion === null ? 0 : comparable.length,
    metric: 'DISCRETE_SUGGESTION_ID_MATCH',
    noEstimatedOption: noOptionContexts + Number(base.suggestion === null), stability,
    status: stability === null ? 'UNRESOLVED' :
      noOptionContexts !== 0 ? 'CONSTRAINT_SENSITIVE' :
      stability === 1 ? 'STABLE' : 'CONTEXT_SENSITIVE',
    scoreType: 'ESTIMATED_SCORE', authority: 'NONE', dispatchAllowed: false,
  };
  return { ...body, receiptDigest: digest('five-five-sensitivity-v2', body) };
}
