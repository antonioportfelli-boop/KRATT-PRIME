function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isoNow(now) {
  const value = now();
  const milliseconds = value instanceof Date ? value.getTime()
    : typeof value === "number" ? value : Date.parse(value);
  if (!Number.isFinite(milliseconds)) throw new TypeError("JACKBOT_READINESS_CLOCK_INVALID");
  return new Date(milliseconds).toISOString();
}

/**
 * Evaluate the already-open JACKBOT host without starting polling or making
 * provider requests. Bindings count as active only when their parent
 * connection has independently verified READ-only evidence.
 */
export function evaluateJackbotHostReadiness(host, {
  minimumVerifiedConnections = 1,
  requireAllConnections = true,
  requireActiveBindings = true,
  now = () => new Date().toISOString(),
} = {}) {
  if (!isRecord(host) || typeof host.snapshot !== "function" ||
      !host.fabric || typeof host.fabric.snapshot !== "function" ||
      !host.runtime || typeof host.runtime.snapshot !== "function") {
    throw new TypeError("JACKBOT_READINESS_HOST_CONTRACT_REQUIRED");
  }
  if (!Number.isSafeInteger(minimumVerifiedConnections) || minimumVerifiedConnections < 1) {
    throw new TypeError("JACKBOT_READINESS_MINIMUM_CONNECTIONS_INVALID");
  }
  if (typeof requireAllConnections !== "boolean" ||
      typeof requireActiveBindings !== "boolean" ||
      typeof now !== "function") {
    throw new TypeError("JACKBOT_READINESS_POLICY_INVALID");
  }

  const fabric = host.fabric.snapshot();
  const runtime = host.runtime.snapshot();
  if (!isRecord(fabric) || !Array.isArray(fabric.connections) ||
      !Array.isArray(fabric.bindings) || !isRecord(runtime)) {
    throw new TypeError("JACKBOT_READINESS_SNAPSHOT_INVALID");
  }

  const connections = fabric.connections;
  const bindings = fabric.bindings;
  const eligibleConnections = connections.filter(item => !item || item.state !== "DISABLED");
  const verified = eligibleConnections.filter(item => item && item.readReady === true);
  const unverified = eligibleConnections.filter(item => !item || item.readReady !== true);
  const verifiedConnectionIds = new Set(verified
    .map(item => item.connectionId)
    .filter(value => typeof value === "string" && value.length > 0));

  const activeCandidates = bindings.filter(item =>
    item && item.state !== "DISABLED" && item.state !== "ERROR" &&
    item.readiness === "READY_FOR_HOST_ACTIVATION"
  );
  const active = activeCandidates.filter(item =>
    typeof item.connectionId === "string" && verifiedConnectionIds.has(item.connectionId)
  );
  const unverifiedActiveBindings = activeCandidates.filter(item =>
    typeof item.connectionId !== "string" || !verifiedConnectionIds.has(item.connectionId)
  );

  const checks = [
    { id: "host-contract", ok: typeof host.open === "function" &&
      typeof host.start === "function" && typeof host.stop === "function" },
    { id: "runtime-open", ok: runtime.configured === true },
    { id: "read-only-boundary", ok: runtime.externalWrites === false },
    { id: "verified-connection-minimum", ok: verified.length >= minimumVerifiedConnections },
    { id: "all-connections-verified", ok: !requireAllConnections || unverified.length === 0 },
    { id: "active-bindings-have-verified-connection", ok: unverifiedActiveBindings.length === 0 },
    { id: "active-binding-minimum", ok: !requireActiveBindings || active.length > 0 },
  ];

  return Object.freeze({
    ready: checks.every(check => check.ok),
    checkedAt: isoNow(now),
    state: runtime.state ?? "UNKNOWN",
    deliveryMode: runtime.deliveryMode ?? null,
    connections: Object.freeze({
      configured: connections.length,
      eligible: eligibleConnections.length,
      verifiedReadOnly: verified.length,
      unverified: unverified.length,
    }),
    bindings: Object.freeze({
      configured: bindings.length,
      active: active.length,
      unverifiedActive: unverifiedActiveBindings.length,
    }),
    checks: Object.freeze(checks.map(check => Object.freeze(check))),
    blockers: Object.freeze(checks.filter(check => !check.ok).map(check => check.id)),
  });
}

async function stopAfterFailure(host) {
  try {
    await host.stop();
    return true;
  } catch {
    return false;
  }
}

/**
 * Open and start the host only when the readiness policy passes. Any failure
 * after an open attempt triggers a best-effort stop so stores/pools are not
 * left open. Error details are deliberately not returned to the caller.
 */
export async function startJackbotHostSafely(host, options = {}) {
  if (!isRecord(host) || typeof host.open !== "function" ||
      typeof host.start !== "function" || typeof host.stop !== "function") {
    throw new TypeError("JACKBOT_STARTUP_HOST_CONTRACT_REQUIRED");
  }

  let readiness = null;
  let errorCode = null;
  try {
    await host.open();
  } catch {
    errorCode = "JACKBOT_HOST_OPEN_FAILED";
  }

  if (errorCode === null) {
    try {
      readiness = evaluateJackbotHostReadiness(host, options);
    } catch {
      errorCode = "JACKBOT_HOST_READINESS_EVALUATION_FAILED";
    }
  }

  if (errorCode === null && !readiness.ready) {
    errorCode = "JACKBOT_HOST_READINESS_BLOCKED";
  }

  if (errorCode !== null) {
    const cleanupCompleted = await stopAfterFailure(host);
    return Object.freeze({
      started: false,
      readiness,
      errorCode,
      cleanupAttempted: true,
      cleanupCompleted,
    });
  }

  try {
    await host.start();
    return Object.freeze({
      started: true,
      readiness,
      errorCode: null,
      cleanupAttempted: false,
      cleanupCompleted: null,
    });
  } catch {
    const cleanupCompleted = await stopAfterFailure(host);
    return Object.freeze({
      started: false,
      readiness,
      errorCode: "JACKBOT_HOST_START_FAILED",
      cleanupAttempted: true,
      cleanupCompleted,
    });
  }
}
