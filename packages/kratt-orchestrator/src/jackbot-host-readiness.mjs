const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,191}$/;

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * Evaluate the already-open JACKBOT host without starting polling or making
 * provider requests. This is an operational gate, not a substitute for the
 * host's cryptographic evidence verifiers.
 */
export function evaluateJackbotHostReadiness(host, {
  minimumVerifiedConnections = 1,
  requireAllConnections = true,
  requireActiveBindings = true,
} = {}) {
  if (!isRecord(host) || typeof host.snapshot !== "function" ||
      !host.fabric || typeof host.fabric.snapshot !== "function" ||
      !host.runtime || typeof host.runtime.snapshot !== "function") {
    throw new TypeError("JACKBOT_READINESS_HOST_CONTRACT_REQUIRED");
  }
  if (!Number.isSafeInteger(minimumVerifiedConnections) || minimumVerifiedConnections < 1) {
    throw new TypeError("JACKBOT_READINESS_MINIMUM_CONNECTIONS_INVALID");
  }

  const fabric = host.fabric.snapshot();
  const runtime = host.runtime.snapshot();
  const connections = Array.isArray(fabric.connections) ? fabric.connections : [];
  const bindings = Array.isArray(fabric.bindings) ? fabric.bindings : [];
  const verified = connections.filter(item => item && item.readReady === true);
  const unverified = connections.filter(item => !item || item.readReady !== true);
  const active = bindings.filter(item =>
    item && item.state !== "DISABLED" && item.state !== "ERROR" &&
    item.readiness === "ACTIVE"
  );

  const checks = [
    { id: "host-contract", ok: typeof host.open === "function" &&
      typeof host.start === "function" && typeof host.stop === "function" },
    { id: "runtime-open", ok: runtime && runtime.configured === true },
    { id: "read-only-boundary", ok: runtime && runtime.externalWrites === false },
    { id: "verified-connection-minimum", ok: verified.length >= minimumVerifiedConnections },
    { id: "all-connections-verified", ok: !requireAllConnections || unverified.length === 0 },
    { id: "active-binding-minimum", ok: !requireActiveBindings || active.length > 0 },
  ];

  return Object.freeze({
    ready: checks.every(check => check.ok),
    checkedAt: new Date().toISOString(),
    state: runtime?.state ?? "UNKNOWN",
    deliveryMode: runtime?.deliveryMode ?? null,
    connections: Object.freeze({
      configured: connections.length,
      verifiedReadOnly: verified.length,
      unverified: unverified.length,
    }),
    bindings: Object.freeze({
      configured: bindings.length,
      active: active.length,
    }),
    checks: Object.freeze(checks.map(check => Object.freeze(check))),
    blockers: Object.freeze(checks.filter(check => !check.ok).map(check => check.id)),
  });
}

/**
 * Open and start the host only when the readiness policy passes. If startup
 * fails, stop is attempted before a redacted error is returned to the caller.
 * The caller remains responsible for process signal handling and DB shutdown.
 */
export async function startJackbotHostSafely(host, options = {}) {
  if (!isRecord(host) || typeof host.open !== "function" ||
      typeof host.start !== "function" || typeof host.stop !== "function") {
    throw new TypeError("JACKBOT_STARTUP_HOST_CONTRACT_REQUIRED");
  }

  await host.open();
  const readiness = evaluateJackbotHostReadiness(host, options);
  if (!readiness.ready) {
    return Object.freeze({
      started: false,
      readiness,
      errorCode: "JACKBOT_HOST_READINESS_BLOCKED",
    });
  }

  try {
    await host.start();
    return Object.freeze({
      started: true,
      readiness,
      errorCode: null,
    });
  } catch {
    try { await host.stop(); } catch { /* preserve the startup failure */ }
    return Object.freeze({
      started: false,
      readiness,
      errorCode: "JACKBOT_HOST_START_FAILED",
    });
  }
}
