import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { PrimeStore } from "../../kratt-core/src/prime-store.mjs";
import { digest, exact, isDigest, isId, isTime } from "../../kratt-core/src/sovereign-cia-trust.mjs";
import { NONCE_KIND } from "../../kratt-core/src/sovereign-nonce-ledger.mjs";
import { APPROVAL } from "./omega/candidate-admission.mjs";
import { NO_RUNTIME } from "./omega/candidate-evidence.mjs";
import { segmentKnowledge } from "../../kratt-core/src/knowledge-segmentation.mjs";
import { createOrchestrator } from "./orchestrator.mjs";
import { createJackbotLoop } from "./jackbot-loop.mjs";
import {
  createInMemoryJackbotFabricStore,
  createJackbotIntegrationFabric,
} from "./jackbot-integration-fabric.mjs";
import {
  createInMemoryFederationEvidenceStore,
  createFederatedRepositoryBridge,
  createGoliathFederationRegistryWriterFromEnvironment,
} from "./federated-repository-bridge.mjs";

const UI_ROOT = fileURLToPath(new URL("../../../products/kratt-prime-console/", import.meta.url));
const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
};
const STATIC_FILES = new Map([
  ["/", "index.html"],
  ["/index.html", "index.html"],
  ["/styles.css", "styles.css"],
  ["/app.js", "app.js"],
]);

function send(response, status, body, contentType = "application/json; charset=utf-8", extraHeaders = {}) {
  response.writeHead(status, {
    "Content-Type": contentType,
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "Cache-Control": "no-store",
    ...extraHeaders,
    "Content-Security-Policy": "default-src 'self'; connect-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; base-uri 'none'; frame-ancestors 'none'",
  });
  response.end(contentType.startsWith("application/json") ? JSON.stringify(body) : body);
}


const REVIEW_PACKET_FIELDS = ["status", ...Object.keys(NO_RUNTIME), "tuple", "tupleDigest", "nonce",
  "signature", "approvalDomain", "keyId", "decision", "nonceDigest", "expiresAt", "consequences"];
const REVIEW_NONCE_FIELDS = ["version", "keyId", "tenant", "nonceId", "requestId", "challenge", "operation",
  "manifestDigest", "policyDigest", "evidenceDigest", "trustRevision", "issuedAt", "expiresAt"];
const REVIEW_CONSEQUENCES = "One immutable sandbox admission. No execution, dispatch, release or production.";

function projectCandidateReview(packet, requestId) {
  if (!exact(packet, REVIEW_PACKET_FIELDS) || packet.status !== "HUMAN_APPROVAL_PENDING" ||
      !Object.entries(NO_RUNTIME).every(([key, value]) => packet[key] === value) ||
      !packet.tuple || typeof packet.tuple !== "object" || Array.isArray(packet.tuple) ||
      !isDigest(packet.tupleDigest) || packet.tupleDigest !== digest("candidate-trust-tuple-v1", packet.tuple) ||
      !exact(packet.nonce, REVIEW_NONCE_FIELDS) || packet.nonce.version !== NONCE_KIND ||
      !isId(packet.nonce.keyId) || !isId(packet.nonce.tenant) || !isId(packet.nonce.nonceId) ||
      packet.nonce.requestId !== requestId || !isId(packet.nonce.requestId) ||
      packet.nonce.operation !== "candidate.admit" || !/^[0-9a-f]{64}$/.test(packet.nonce.challenge) ||
      ![packet.nonce.manifestDigest, packet.nonce.policyDigest, packet.nonce.evidenceDigest].every(isDigest) ||
      !Number.isSafeInteger(packet.nonce.trustRevision) || packet.nonce.trustRevision < 1 ||
      !isTime(packet.nonce.issuedAt) || !isTime(packet.nonce.expiresAt) ||
      packet.nonce.issuedAt >= packet.nonce.expiresAt ||
      typeof packet.signature !== "string" || !/^[A-Za-z0-9_-]{86}$/.test(packet.signature) ||
      Buffer.from(packet.signature, "base64url").length !== 64 ||
      Buffer.from(packet.signature, "base64url").toString("base64url") !== packet.signature ||
      packet.approvalDomain !== APPROVAL || !isId(packet.keyId) ||
      packet.decision !== "APPROVE_CANDIDATE_ADMISSION" ||
      !isDigest(packet.nonceDigest) || packet.nonceDigest !== digest(NONCE_KIND, packet.nonce) ||
      !isTime(packet.expiresAt) || packet.expiresAt <= Date.now() ||
      packet.expiresAt > packet.nonce.expiresAt || packet.consequences !== REVIEW_CONSEQUENCES) {
    throw new TypeError("CANDIDATE_REVIEW_PACKET_INVALID");
  }
  return Object.freeze({
    status: packet.status,
    ...NO_RUNTIME,
    tuple: packet.tuple,
    tupleDigest: packet.tupleDigest,
    nonce: packet.nonce,
    signature: packet.signature,
    approvalDomain: packet.approvalDomain,
    keyId: packet.keyId,
    decision: packet.decision,
    nonceDigest: packet.nonceDigest,
    expiresAt: packet.expiresAt,
    consequences: packet.consequences,
  });
}

function isLoopbackRemote(address) {
  return address === "127.0.0.1" || address === "::1" || address === "::ffff:127.0.0.1";
}


function isLoopbackHostname(hostname) {
  return hostname === "127.0.0.1" || hostname === "[::1]" || hostname === "localhost";
}

// A loopback socket alone does not stop DNS rebinding: a hostile hostname can
// resolve to 127.0.0.1. Validate both the HTTP authority and any browser Origin.
function isLoopbackAuthority(value) {
  if (typeof value !== "string" || value.length < 1 || value.length > 255) return false;
  try {
    const parsed = new URL(`http://${value}`);
    return !parsed.username && !parsed.password && parsed.pathname === "/" &&
      !parsed.search && !parsed.hash && isLoopbackHostname(parsed.hostname.toLowerCase());
  } catch { return false; }
}

function isLoopbackOrigin(value, requestAuthority) {
  if (value === undefined) return true; // Native clients must still pass host authorization.
  if (typeof value !== "string" || value === "null" || value.length > 512 ||
      typeof requestAuthority !== "string") return false;
  try {
    const parsed = new URL(value);
    return parsed.protocol === "http:" && !parsed.username && !parsed.password &&
      parsed.pathname === "/" && !parsed.search && !parsed.hash &&
      isLoopbackHostname(parsed.hostname.toLowerCase()) &&
      parsed.host.toLowerCase() === requestAuthority.toLowerCase();
  } catch { return false; }
}

function candidateReviewAuthHeaders(headers) {
  return Object.freeze({
    authorization: headers.authorization ?? null,
    cookie: headers.cookie ?? null,
    host: headers.host ?? null,
    origin: headers.origin ?? null,
    "sec-fetch-site": headers["sec-fetch-site"] ?? null,
    "sec-fetch-mode": headers["sec-fetch-mode"] ?? null,
    "sec-fetch-dest": headers["sec-fetch-dest"] ?? null,
  });
}


async function readJson(request, limit = 8192) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > limit) throw new Error("REQUEST_BODY_TOO_LARGE");
    chunks.push(chunk);
  }
  if (!size) return {};
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

/**
 * Loopback-only local KRATT console.
 *
 * Runtime provider credentials/probes are injected by a trusted host. The local
 * default only loads the declarative integration fabric and never creates
 * external connections or writes. Direct CLI startup persists the fabric using
 * PrimeStore; tests and previews may inject an isolated store.
 */
export function createLocalServer({
  port = 4174,
  host = "127.0.0.1",
  jackbotFabricStore = createInMemoryJackbotFabricStore(),
  probeConnection = null,
  verifyConnectionEvidence = null,
  jackbotFabric: injectedJackbotFabric = null,
  jackbotRuntime = null,
  jackbotProviderHost = null,
  jackbotInformationApi = null,
  federationStore = createInMemoryFederationEvidenceStore(),
  federationProviders = null,
  verifyFederationObservation = null,
  federationRegistryWriter = null,
  federatedRepositoryBridge: injectedFederatedRepositoryBridge = null,
  authorizeRuntimeControl = null,
  orchestrator: injectedOrchestrator = null,
  candidateReview = null,
  authorizeCandidateReview = null,
} = {}) {
  if (jackbotRuntime !== null && jackbotProviderHost !== null) {
    throw new TypeError("LOCAL_SERVER_JACKBOT_RUNTIME_SOURCE_AMBIGUOUS");
  }
  const activeJackbotRuntime = jackbotProviderHost ?? jackbotRuntime;
  if (activeJackbotRuntime !== null &&
      (typeof activeJackbotRuntime.open !== "function" ||
       typeof activeJackbotRuntime.snapshot !== "function" ||
       typeof activeJackbotRuntime.runOnce !== "function" ||
       typeof activeJackbotRuntime.start !== "function" ||
       typeof activeJackbotRuntime.stop !== "function")) {
    throw new TypeError("LOCAL_SERVER_JACKBOT_RUNTIME_CONTRACT_INVALID");
  }
  if (jackbotProviderHost !== null &&
      (!jackbotProviderHost.fabric ||
       typeof jackbotProviderHost.fabric.open !== "function" ||
       typeof jackbotProviderHost.fabric.snapshot !== "function")) {
    throw new TypeError("LOCAL_SERVER_JACKBOT_PROVIDER_HOST_FABRIC_CONTRACT_INVALID");
  }
  if (jackbotInformationApi !== null && typeof jackbotInformationApi.handle !== "function") {
    throw new TypeError("LOCAL_SERVER_JACKBOT_INFORMATION_API_CONTRACT_INVALID");
  }
  if (authorizeRuntimeControl !== null && typeof authorizeRuntimeControl !== "function") {
    throw new TypeError("LOCAL_SERVER_JACKBOT_RUNTIME_AUTHORIZER_CONTRACT_INVALID");
  }
  if (candidateReview !== null && typeof candidateReview.review !== "function") {
    throw new TypeError("LOCAL_SERVER_CANDIDATE_REVIEW_CONTRACT_INVALID");
  }
  if (authorizeCandidateReview !== null && typeof authorizeCandidateReview !== "function") {
    throw new TypeError("LOCAL_SERVER_CANDIDATE_REVIEW_AUTHORIZER_CONTRACT_INVALID");
  }
  if (host !== "127.0.0.1" && host !== "::1" && host !== "localhost") {
    throw new TypeError("LOCAL_SERVER_MUST_BIND_LOOPBACK");
  }

  const orchestrator = injectedOrchestrator ?? createOrchestrator();
  if (!orchestrator ||
      typeof orchestrator.registerAdapter !== "function" ||
      typeof orchestrator.subscribeEvents !== "function" ||
      typeof orchestrator.snapshot !== "function" ||
      typeof orchestrator.verifyJournal !== "function") {
    throw new TypeError("LOCAL_SERVER_ORCHESTRATOR_CONTRACT_INVALID");
  }
  const adapters = [
    ["telegram", "Telegram", "messaging", ["message.read", "channel.read"], true, false],
    ["rss-primary", "RSS / Atom", "feed", ["feed.read", "source.capture"], true, false],
    ["github", "GitHub", "source-control", ["repo.read", "workflow.read"], true, false],
    ["slack", "Slack", "workspace", ["message.read", "channel.read"], true, false],
    ["web-research", "Web research", "research", ["search.read", "page.capture"], true, false],
  ];
  for (const [id, name, kind, capabilities, read, write] of adapters) {
    orchestrator.registerAdapter({
      id,
      name,
      kind,
      capabilities,
      permissions: { read, write },
    });
  }

  const jackbot = createJackbotLoop({ subscribeEvents: orchestrator.subscribeEvents });
  const jackbotStart = jackbot.start();
  if (jackbotStart.status !== "OK") throw new Error("JACKBOT_START_FAILED");

  const jackbotFabric = injectedJackbotFabric ?? jackbotProviderHost?.fabric ?? createJackbotIntegrationFabric({
    store: jackbotFabricStore,
    probeConnection,
    verifyConnectionEvidence,
  });
  if (!jackbotFabric || typeof jackbotFabric.open !== "function" ||
      typeof jackbotFabric.snapshot !== "function") {
    throw new TypeError("LOCAL_SERVER_JACKBOT_FABRIC_CONTRACT_INVALID");
  }

  const federatedRepositoryBridge = injectedFederatedRepositoryBridge ??
    createFederatedRepositoryBridge({
      store: federationStore,
      providers: federationProviders,
      verifyObservation: verifyFederationObservation,
      registryWriter: federationRegistryWriter,
    });
  if (!federatedRepositoryBridge ||
      typeof federatedRepositoryBridge.open !== "function" ||
      typeof federatedRepositoryBridge.snapshot !== "function" ||
      typeof federatedRepositoryBridge.reconcile !== "function") {
    throw new TypeError("LOCAL_SERVER_FEDERATED_REPOSITORY_BRIDGE_CONTRACT_INVALID");
  }

  async function runtimeControlAllowed(action, request, pathname) {
    if (typeof authorizeRuntimeControl !== "function") return false;
    try {
      return await authorizeRuntimeControl(Object.freeze({
        action,
        method: request.method,
        pathname,
        headers: Object.freeze({ ...request.headers }),
      })) === true;
    } catch {
      return false;
    }
  }

  let runtimeOpenAttempted = false;
  let candidateReviewInFlight = 0;
  const candidateReviewMaxInFlight = 4;
  const server = createServer(async (request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    const candidateReviewMatch = /^\/api\/omega\/candidate-review\/([^/]+)$/.exec(url.pathname);
    if (candidateReviewMatch) {
      if (request.method !== "GET") {
        return send(response, 405, { status: "DENY", reason: "METHOD_NOT_ALLOWED" }, undefined, { Allow: "GET" });
      }
      if (!candidateReview || typeof authorizeCandidateReview !== "function") {
        return send(response, 503, { status: "UNAVAILABLE", reason: "CANDIDATE_REVIEW_NOT_CONFIGURED" });
      }
      let requestId;
      try { requestId = decodeURIComponent(candidateReviewMatch[1]); }
      catch { return send(response, 400, { status: "DENY", reason: "REQUEST_ID_INVALID" }); }
      if (!isId(requestId)) return send(response, 400, { status: "DENY", reason: "REQUEST_ID_INVALID" });
      const remoteAddress = request.socket.remoteAddress ?? "";
      if (!isLoopbackRemote(remoteAddress)) return send(response, 403, { status: "DENY", reason: "LOOPBACK_REQUIRED" });
      if (!isLoopbackAuthority(request.headers.host)) {
        return send(response, 403, { status: "DENY", reason: "LOOPBACK_HOST_REQUIRED" });
      }
      if (!isLoopbackOrigin(request.headers.origin, request.headers.host)) {
        return send(response, 403, { status: "DENY", reason: "ORIGIN_NOT_ALLOWED" });
      }
      const fetchSite = request.headers["sec-fetch-site"];
      if (fetchSite !== undefined && !["same-origin", "same-site", "none"].includes(fetchSite)) {
        return send(response, 403, { status: "DENY", reason: "CROSS_SITE_REQUEST_DENIED" });
      }
      if ((request.headers["content-length"] !== undefined && request.headers["content-length"] !== "0") ||
          request.headers["transfer-encoding"] !== undefined) {
        return send(response, 400, { status: "DENY", reason: "GET_BODY_NOT_ALLOWED" });
      }
      let authorized = false;
      try {
        authorized = await authorizeCandidateReview(Object.freeze({
          requestId,
          method: "GET",
          remoteAddress,
          headers: candidateReviewAuthHeaders(request.headers),
        })) === true;
      } catch { /* Authorization failures are deliberately indistinguishable. */ }
      if (!authorized) return send(response, 403, { status: "DENY", reason: "CANDIDATE_REVIEW_UNAUTHORIZED" });
      if (candidateReviewInFlight >= candidateReviewMaxInFlight) {
        return send(response, 429, { status: "DENY", reason: "CANDIDATE_REVIEW_BUSY" }, undefined, { "Retry-After": "1" });
      }
      candidateReviewInFlight++;
      try {
        const packet = await candidateReview.review(requestId);
        return send(response, 200, projectCandidateReview(packet, requestId));
      } catch {
        return send(response, 409, { status: "DENY", reason: "CANDIDATE_REVIEW_NOT_READY", ...NO_RUNTIME });
      } finally {
        candidateReviewInFlight--;
      }
    }
    if (url.pathname === "/api/jackbot/federation/v25.6") {
      if (request.method !== "GET") {
        return send(response, 405, { status: "DENY", reason: "READ_ONLY_ROUTE" }, undefined, { Allow: "GET" });
      }
      return send(response, 200, federatedRepositoryBridge.snapshot());
    }
    if (url.pathname === "/api/jackbot/federation/v25.6/reconcile") {
      if (request.method !== "POST") {
        return send(response, 405, { status: "DENY", reason: "METHOD_NOT_ALLOWED" }, undefined, { Allow: "POST" });
      }
      if ((request.headers["content-length"] !== undefined && request.headers["content-length"] !== "0") ||
          request.headers["transfer-encoding"] !== undefined) {
        return send(response, 400, { status: "DENY", reason: "BODY_NOT_ALLOWED" });
      }
      if (!await runtimeControlAllowed("federation-reconcile", request, url.pathname)) {
        return send(response, 403, { status: "DENY", reason: "FEDERATION_RECONCILIATION_UNAUTHORIZED" });
      }
      const result = await federatedRepositoryBridge.reconcile();
      return send(response, result.status === "OK" ? 200 : 503, result);
    }
    const informationRoute = /^\/api\/jackbot\/(?:health|status|sources|events|changes|reports(?:\/[^/]+)?|analysis\/latest|findings|blockers|metrics|security\/findings)$/.test(url.pathname);
    if (informationRoute) {
      if (!jackbotInformationApi) return send(response, 503, { error: "JACKBOT_INFORMATION_API_NOT_CONFIGURED" });
      const result = await jackbotInformationApi.handle({
        method: request.method,
        pathname: url.pathname,
        searchParams: url.searchParams,
        headers: request.headers,
      });
      return send(response, result.status, result.body);
    }
    if (request.method === "GET" && url.pathname === "/api/health") {
      const fabric = jackbotFabric.snapshot();
      return send(response, 200, {
        status: "ok",
        mode: "local-development",
        host: "loopback",
        externalConnections: false,
        externalWrites: false,
        jackbot: jackbot.snapshot().status,
        federation: federatedRepositoryBridge.snapshot().summary,
        integrationFabric: {
          status: fabric.status,
          connections: fabric.summary.connections,
          verifiedReadConnections: fabric.summary.verifiedReadConnections,
          bindings: fabric.summary.bindings,
          readyBindings: fabric.summary.readyBindings,
        },
        providerRuntime: activeJackbotRuntime
          ? activeJackbotRuntime.snapshot()
          : { state: "NOT_CONFIGURED", configured: false, externalConnections: false, externalWrites: false },
      });
    }
    if (request.method === "GET" && url.pathname === "/api/jackbot") {
      return send(response, 200, {
        ...jackbot.snapshot(),
        integrationFabric: jackbotFabric.snapshot(),
      });
    }
    if (request.method === "GET" && url.pathname === "/api/jackbot/fabric") {
      return send(response, 200, jackbotFabric.snapshot());
    }
    if (request.method === "GET" && url.pathname === "/api/jackbot/connections") {
      return send(response, 200, {
        connections: jackbotFabric.snapshot().connections,
      });
    }
    if (request.method === "GET" && url.pathname === "/api/jackbot/bindings") {
      return send(response, 200, {
        bindings: jackbotFabric.snapshot().bindings,
      });
    }
    if (request.method === "GET" && url.pathname === "/api/jackbot/runtime") {
      return send(response, 200, activeJackbotRuntime
        ? activeJackbotRuntime.snapshot()
        : { state: "NOT_CONFIGURED", configured: false, externalConnections: false, externalWrites: false });
    }
    if (request.method === "POST" && url.pathname === "/api/jackbot/runtime/run") {
      if (!activeJackbotRuntime) return send(response, 503, { status: "UNAVAILABLE", reason: "JACKBOT_RUNTIME_NOT_CONFIGURED" });
      if (!await runtimeControlAllowed("run", request, url.pathname)) {
        return send(response, 403, { status: "FORBIDDEN", reason: "JACKBOT_RUNTIME_CONTROL_DENIED" });
      }
      const result = await activeJackbotRuntime.runOnce();
      return send(response, result.status === "DEGRADED" ? 503 : 200, result);
    }
    if (request.method === "POST" && url.pathname === "/api/jackbot/runtime/start") {
      if (!activeJackbotRuntime) return send(response, 503, { status: "UNAVAILABLE", reason: "JACKBOT_RUNTIME_NOT_CONFIGURED" });
      if (!await runtimeControlAllowed("start", request, url.pathname)) {
        return send(response, 403, { status: "FORBIDDEN", reason: "JACKBOT_RUNTIME_CONTROL_DENIED" });
      }
      return send(response, 200, await activeJackbotRuntime.start());
    }
    if (request.method === "POST" && url.pathname === "/api/jackbot/runtime/stop") {
      if (!activeJackbotRuntime) return send(response, 503, { status: "UNAVAILABLE", reason: "JACKBOT_RUNTIME_NOT_CONFIGURED" });
      if (!await runtimeControlAllowed("stop", request, url.pathname)) {
        return send(response, 403, { status: "FORBIDDEN", reason: "JACKBOT_RUNTIME_CONTROL_DENIED" });
      }
      return send(response, 200, await activeJackbotRuntime.stop());
    }
    if (request.method === "GET" && url.pathname === "/api/state") {
      return send(response, 200, orchestrator.snapshot());
    }
    if (request.method === "GET" && url.pathname === "/api/events") {
      return send(response, 200, { events: orchestrator.snapshot().journal });
    }
    if (request.method === "GET" && url.pathname === "/api/verify") {
      return send(response, 200, orchestrator.verifyJournal());
    }
    if (request.method === "POST" && url.pathname === "/api/intake") {
      if (!request.headers["content-type"]?.includes("application/json")) {
        return send(response, 415, { error: "JSON_CONTENT_TYPE_REQUIRED" });
      }
      try {
        const body = await readJson(request, 300_000);
        let preflight = null;
        if (typeof body.content === "string" && body.content.length) {
          preflight = segmentKnowledge({
            sourceId: "local-preflight",
            sourceUrl: body.sourceUrl ?? null,
            observedAt: new Date().toISOString(),
            content: body.content,
            locale: body.locale ?? "und",
            maxSegmentChars: body.maxSegmentChars ?? 1200,
          });
        }
        const intake = orchestrator.recordLocalIntake({
          label: body.label,
          sourceType: body.sourceType,
          actor: body.actor ?? "architect",
        });
        if (intake.status !== "OK") return send(response, 400, intake);
        let segmentation = null;
        if (preflight) {
          segmentation = segmentKnowledge({
            sourceId: intake.intake.sourceId,
            sourceUrl: body.sourceUrl ?? null,
            observedAt: intake.intake.receivedAt,
            content: body.content,
            locale: body.locale ?? "und",
            maxSegmentChars: body.maxSegmentChars ?? 1200,
          });
          orchestrator.recordLocalSegmentation({
            sourceId: segmentation.sourceId,
            sourceDigest: segmentation.sourceDigest,
            segmentCount: segmentation.segmentCount,
            actor: body.actor ?? "architect",
          });
        }
        return send(response, 201, { status:"OK", reason:"LOCAL_INTAKE_RECORDED", intake:intake.intake, segmentation });
      } catch (error) {
        const reason = error instanceof SyntaxError ? "JSON_INVALID" : error.message;
        return send(response, reason === "REQUEST_BODY_TOO_LARGE" ? 413 : 400, { error: reason });
      }
    }
    if (request.method === "GET" && STATIC_FILES.has(url.pathname)) {
      const filename = STATIC_FILES.get(url.pathname);
      try {
        const content = await readFile(new URL(filename, pathToFileURL(UI_ROOT + "/")));
        const extension = filename.slice(filename.lastIndexOf("."));
        return send(response, 200, content.toString("utf8"), MIME[extension]);
      } catch {
        return send(response, 404, { error: "STATIC_ASSET_NOT_FOUND" });
      }
    }
    return send(response, 404, { error: "NOT_FOUND" });
  });

  return Object.freeze({
    server,
    orchestrator,
    jackbot,
    jackbotFabric,
    jackbotRuntime: activeJackbotRuntime,
    jackbotProviderHost,
    jackbotInformationApi,
    candidateReview,
    async listen() {
      if (server.listening) return server.address();
      try {
        await jackbotFabric.open();
        await federatedRepositoryBridge.open();
        if (activeJackbotRuntime) {
          runtimeOpenAttempted = true;
          await activeJackbotRuntime.open();
        }
        return await new Promise((resolve, reject) => {
          const onError = error => {
            server.removeListener("listening", onListening);
            reject(error);
          };
          const onListening = () => {
            server.removeListener("error", onError);
            resolve(server.address());
          };
          server.once("error", onError);
          server.once("listening", onListening);
          server.listen(port, host);
        });
      } catch (error) {
        if (activeJackbotRuntime && runtimeOpenAttempted) {
          try { await activeJackbotRuntime.stop(); } catch { /* best-effort startup rollback */ }
          runtimeOpenAttempted = false;
        }
        throw error;
      }
    },
    async close() {
      jackbot.stop();
      let runtimeStopError = null;
      if (activeJackbotRuntime && runtimeOpenAttempted) {
        runtimeOpenAttempted = false;
        try { await activeJackbotRuntime.stop(); }
        catch (error) { runtimeStopError = error; }
      }
      if (server.listening) {
        await new Promise((resolve, reject) => {
          server.close(error => error ? reject(error) : resolve());
        });
      }
      if (runtimeStopError) throw runtimeStopError;
    },
  });
}

const invokedPath = process.argv[1] ? pathToFileURL(process.argv[1]).href : null;
if (invokedPath === import.meta.url) {
  const port = Number(process.env.KRATT_PORT ?? 4174);
  const storePath = process.env.KRATT_JACKBOT_FABRIC_STORE_PATH ??
    join(homedir(), ".kratt-prime", "jackbot-fabric.journal");
  const federationStorePath = process.env.KRATT_FEDERATION_STORE_PATH ??
    join(homedir(), ".kratt-prime", "federated-repository-evidence.journal");

  let federationRegistryWriter = null;
  let app = null;
  try {
    federationRegistryWriter = await createGoliathFederationRegistryWriterFromEnvironment();
    app = createLocalServer({
      port,
      jackbotFabricStore: new PrimeStore({ path: storePath }),
      federationStore: new PrimeStore({ path: federationStorePath }),
      federationRegistryWriter,
    });
    const address = await app.listen();
    process.stdout.write("KRATT PRIME local console listening on http://127.0.0.1:" + address.port + "\n");
    process.stdout.write("JACKBOT fabric journal: " + storePath + "\n");
    process.stdout.write("Federation evidence journal: " + federationStorePath + "\n");
    process.stdout.write("GOLIATH evidence registry: " +
      (federationRegistryWriter ? "VERIFIED TLS / RESTRICTED PG17 ROLE" : "DISABLED") + "\n");
    process.stdout.write("Provider reads still require an injected authenticated host connector and independent verifier\n");

    let shutdownPromise = null;
    const shutdown = () => {
      if (shutdownPromise) return shutdownPromise;
      shutdownPromise = (async () => {
        try {
          await app.close();
        } finally {
          if (federationRegistryWriter?.close) {
            await federationRegistryWriter.close();
          }
        }
      })().catch(() => {
        process.stderr.write("KRATT local shutdown encountered a resource cleanup error\n");
        process.exitCode = 1;
      });
      return shutdownPromise;
    };
    process.once("SIGINT", () => { void shutdown(); });
    process.once("SIGTERM", () => { void shutdown(); });
  } catch {
    if (federationRegistryWriter?.close) {
      try { await federationRegistryWriter.close(); } catch { /* do not expose connection details */ }
    }
    process.stderr.write("KRATT local server bootstrap failed; GOLIATH evidence sink remains closed\n");
    process.exitCode = 1;
  }
}
