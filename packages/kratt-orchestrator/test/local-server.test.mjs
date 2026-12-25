import test from "node:test";
import assert from "node:assert/strict";
import { request as httpRequest } from "node:http";
import { createLocalServer } from "../src/local-server.mjs";
import { digest } from "../../kratt-core/src/sovereign-cia-trust.mjs";
import { NONCE_KIND } from "../../kratt-core/src/sovereign-nonce-ledger.mjs";
import { APPROVAL } from "../src/omega/candidate-admission.mjs";
import { NO_RUNTIME } from "../src/omega/candidate-evidence.mjs";

function rawGet(url, headers = {}) {
  const target = new URL(url);
  return new Promise((resolve, reject) => {
    const request = httpRequest({
      hostname: target.hostname,
      port: Number(target.port),
      path: target.pathname + target.search,
      method: "GET",
      headers,
    }, response => {
      const chunks = [];
      response.on("data", chunk => chunks.push(chunk));
      response.on("end", () => resolve({
        status: response.statusCode,
        headers: response.headers,
        body: Buffer.concat(chunks).toString("utf8"),
      }));
    });
    request.on("error", reject);
    request.end();
  });
}

function candidateReviewPacket(requestId) {
  const now = Date.now();
  const nonce = {
    version: NONCE_KIND,
    keyId: "nonce-issuer",
    tenant: "tenant-test",
    nonceId: "nonce-test",
    requestId,
    challenge: "a".repeat(64),
    operation: "candidate.admit",
    manifestDigest: "sha256:" + "1".repeat(64),
    policyDigest: "sha256:" + "2".repeat(64),
    evidenceDigest: "sha256:" + "3".repeat(64),
    trustRevision: 1,
    issuedAt: now - 100,
    expiresAt: now + 60_000,
  };
  const tuple = { tenant: "tenant-test", candidateId: "candidate-test", sourceCommit: "a".repeat(40) };
  return {
    status: "HUMAN_APPROVAL_PENDING",
    ...NO_RUNTIME,
    tuple,
    tupleDigest: digest("candidate-trust-tuple-v1", tuple),
    nonce,
    signature: Buffer.alloc(64, 7).toString("base64url"),
    approvalDomain: APPROVAL,
    keyId: "human-approval-key",
    decision: "APPROVE_CANDIDATE_ADMISSION",
    nonceDigest: digest(NONCE_KIND, nonce),
    expiresAt: nonce.expiresAt,
    consequences: "One immutable sandbox admission. No execution, dispatch, release or production.",
  };
}


test("local server serves UI and loopback-only health/state APIs", async () => {
  const app = createLocalServer({ port: 0, host: "127.0.0.1" });
  const address = await app.listen();
  const origin = `http://127.0.0.1:${address.port}`;
  try {
    const healthResponse = await fetch(`${origin}/api/health`);
    assert.equal(healthResponse.status, 200);
    const health = await healthResponse.json();
    assert.equal(health.mode, "local-development");
    assert.equal(health.externalConnections, false);
    assert.equal(health.externalWrites, false);

    const page = await fetch(origin);
    assert.equal(page.status, 200);
    assert.match(await page.text(), /KRATT PRIME — Intelligence Operations/);

    const state = await (await fetch(`${origin}/api/state`)).json();
    assert.equal(state.adapters.length, 5);
    assert.ok(state.adapters.every(adapter => adapter.state === "DISCOVERED"));

    const verification = await (await fetch(`${origin}/api/verify`)).json();
    assert.equal(verification.status, "OK");
    assert.equal(verification.eventCount, 5);
  } finally {
    await app.close();
  }
});

test("local server accepts bounded intake and rejects malformed source contracts", async () => {
  const app = createLocalServer({ port: 0, host: "127.0.0.1" });
  const address = await app.listen();
  const origin = `http://127.0.0.1:${address.port}`;
  try {
    const accepted = await fetch(`${origin}/api/intake`, {
      method:"POST",
      headers:{ "Content-Type":"application/json" },
      body:JSON.stringify({ label:"Baltic infrastructure watch", sourceType:"rss_atom" }),
    });
    assert.equal(accepted.status, 201);
    const result = await accepted.json();
    assert.equal(result.intake.networkAccess, false);

    const rejected = await fetch(`${origin}/api/intake`, {
      method:"POST",
      headers:{ "Content-Type":"application/json" },
      body:JSON.stringify({ label:"Live Telegram poll", sourceType:"telegram_live" }),
    });
    assert.equal(rejected.status, 400);
  } finally {
    await app.close();
  }
});

test("local server refuses non-loopback bind addresses", () => {
  assert.throws(() => createLocalServer({ host:"0.0.0.0" }), /LOCAL_SERVER_MUST_BIND_LOOPBACK/);
});


test("local intake automatically segments supplied text and records provenance metadata", async () => {
  const app = createLocalServer({ port: 0, host: "127.0.0.1" });
  const address = await app.listen();
  const origin = `http://127.0.0.1:${address.port}`;
  try {
    const response = await fetch(`${origin}/api/intake`, {
      method:"POST",
      headers:{ "Content-Type":"application/json" },
      body:JSON.stringify({
        label:"Evidence segmentation pilot",
        sourceType:"manual_url",
        sourceUrl:"https://example.test/brief",
        content:"First paragraph contains a supported statement.\n\nSecond paragraph contains a separate unreviewed statement.",
      }),
    });
    assert.equal(response.status, 201);
    const payload = await response.json();
    assert.equal(payload.segmentation.segmentCount, 2);
    assert.equal(payload.segmentation.segments[0].reviewState, "UNREVIEWED");
    assert.equal(payload.segmentation.segments[0].sourceId, payload.intake.sourceId);

    const state = await (await fetch(`${origin}/api/state`)).json();
    assert.equal(state.segmentations.length, 1);
    assert.equal(state.journal.at(-1).type, "KNOWLEDGE_SEGMENTED");
    assert.equal(state.journal.at(-1).source, payload.intake.sourceId);
  } finally {
    await app.close();
  }
});

test("invalid segmentation input is rejected before an intake is recorded", async () => {
  const app = createLocalServer({ port: 0, host: "127.0.0.1" });
  const address = await app.listen();
  const origin = `http://127.0.0.1:${address.port}`;
  try {
    const response = await fetch(`${origin}/api/intake`, {
      method:"POST",
      headers:{ "Content-Type":"application/json" },
      body:JSON.stringify({
        label:"Invalid text",
        sourceType:"manual_url",
        content:"   ",
      }),
    });
    assert.equal(response.status, 400);
    const state = await (await fetch(`${origin}/api/state`)).json();
    assert.equal(state.intakes.length, 0);
  } finally {
    await app.close();
  }
});


test("local server wires an injected JACKBOT provider host through its fabric and lifecycle", async () => {
  const calls = [];
  const providerHost = {
    fabric: {
      async open() { calls.push("fabric.open"); },
      snapshot() {
        return {
          status: "CONFIGURED_UNVERIFIED",
          summary: { connections: 14, verifiedReadConnections: 0, bindings: 14, readyBindings: 0 },
          connections: [],
          bindings: [],
        };
      },
    },
    async open() { calls.push("host.open"); },
    snapshot() {
      return { state: "READY_FOR_TEST", configured: true, externalConnections: false, externalWrites: false };
    },
    async runOnce() { calls.push("runOnce"); return { status: "OK", events: 0 }; },
    async start() { calls.push("start"); return { status: "STARTED" }; },
    async stop() { calls.push("stop"); return { status: "STOPPED" }; },
  };
  const app = createLocalServer({
    port: 0,
    host: "127.0.0.1",
    jackbotProviderHost: providerHost,
    authorizeRuntimeControl: async () => true,
  });
  const address = await app.listen();
  const origin = `http://127.0.0.1:${address.port}`;
  try {
    const health = await (await fetch(`${origin}/api/health`)).json();
    assert.equal(health.integrationFabric.bindings, 14);
    assert.equal(health.providerRuntime.state, "READY_FOR_TEST");

    const runtime = await (await fetch(`${origin}/api/jackbot/runtime`)).json();
    assert.equal(runtime.state, "READY_FOR_TEST");

    const run = await fetch(`${origin}/api/jackbot/runtime/run`, { method: "POST" });
    assert.equal(run.status, 200);
    assert.equal((await run.json()).events, 0);

    const start = await fetch(`${origin}/api/jackbot/runtime/start`, { method: "POST" });
    assert.equal(start.status, 200);
    const stop = await fetch(`${origin}/api/jackbot/runtime/stop`, { method: "POST" });
    assert.equal(stop.status, 200);
  } finally {
    await app.close();
  }
  assert.deepEqual(calls, ["fabric.open", "host.open", "runOnce", "start", "stop", "stop"]);
});

test("local server refuses ambiguous JACKBOT runtime and provider-host injection", () => {
  const runtime = { open() {}, snapshot() {}, runOnce() {}, start() {}, stop() {} };
  const providerHost = {
    ...runtime,
    fabric: { open() {}, snapshot() {} },
  };
  assert.throws(
    () => createLocalServer({ jackbotRuntime: runtime, jackbotProviderHost: providerHost }),
    /LOCAL_SERVER_JACKBOT_RUNTIME_SOURCE_AMBIGUOUS/,
  );
});


test("closing before listen does not stop a provider runtime that the server never opened", async () => {
  const calls = [];
  const runtime = {
    fabric: { async open() {}, snapshot() { return { status: "READY", summary: { connections: 0, verifiedReadConnections: 0, bindings: 0, readyBindings: 0 }, connections: [], bindings: [] }; } },
    async open() { calls.push("open"); },
    snapshot() { return { state: "STOPPED", configured: true, externalWrites: false }; },
    async runOnce() { return { status: "OK" }; },
    async start() { return { state: "RUNNING" }; },
    async stop() { calls.push("stop"); return { state: "STOPPED" }; },
  };
  const app = createLocalServer({ port: 0, host: "127.0.0.1", jackbotProviderHost: runtime });
  await app.close();
  assert.deepEqual(calls, []);
});

test("listen failure rolls back an injected runtime exactly once", async () => {
  const blocker = createLocalServer({ port: 0, host: "127.0.0.1" });
  const address = await blocker.listen();
  const calls = [];
  const runtime = {
    fabric: { async open() {}, snapshot() { return { status: "READY", summary: { connections: 0, verifiedReadConnections: 0, bindings: 0, readyBindings: 0 }, connections: [], bindings: [] }; } },
    async open() { calls.push("open"); },
    snapshot() { return { state: "READY", configured: true, externalWrites: false }; },
    async runOnce() { return { status: "OK" }; },
    async start() { return { state: "RUNNING" }; },
    async stop() { calls.push("stop"); return { state: "STOPPED" }; },
  };
  const app = createLocalServer({ port: address.port, host: "127.0.0.1", jackbotProviderHost: runtime });
  try {
    await assert.rejects(app.listen(), error => error?.code === "EADDRINUSE");
    assert.deepEqual(calls, ["open", "stop"]);
  } finally {
    await app.close();
    await blocker.close();
  }
  assert.deepEqual(calls, ["open", "stop"]);
});


test("repeated listen calls return the existing address without reopening or stopping runtime", async () => {
  const calls = [];
  const runtime = {
    fabric: { async open() {}, snapshot() { return { status: "READY", summary: { connections: 0, verifiedReadConnections: 0, bindings: 0, readyBindings: 0 }, connections: [], bindings: [] }; } },
    async open() { calls.push("open"); },
    snapshot() { return { state: "READY", configured: true, externalWrites: false }; },
    async runOnce() { return { status: "OK" }; },
    async start() { return { state: "RUNNING" }; },
    async stop() { calls.push("stop"); return { state: "STOPPED" }; },
  };
  const app = createLocalServer({ port: 0, host: "127.0.0.1", jackbotProviderHost: runtime });
  try {
    const first = await app.listen();
    const second = await app.listen();
    assert.deepEqual(second, first);
    assert.deepEqual(calls, ["open"]);
  } finally {
    await app.close();
  }
  assert.deepEqual(calls, ["open", "stop"]);
});


test("candidate review endpoint is disabled unless both trusted service and host authorizer are injected", async () => {
  let calls = 0;
  const app = createLocalServer({ port: 0, host: "127.0.0.1", candidateReview: { async review() { calls++; } } });
  const address = await app.listen();
  try {
    const response = await fetch(`http://127.0.0.1:${address.port}/api/omega/candidate-review/request-1`);
    assert.equal(response.status, 503);
    assert.equal(calls, 0);
  } finally { await app.close(); }
});

test("candidate review endpoint exposes only an authorized, bound, no-runtime review packet", async () => {
  const calls = [];
  const requestId = "request-review-1";
  const packet = candidateReviewPacket(requestId);
  const app = createLocalServer({
    port: 0,
    host: "127.0.0.1",
    candidateReview: { async review(id) { calls.push(["review", id]); return packet; } },
    authorizeCandidateReview: async context => {
      calls.push(["authorize", context.requestId, context.method, context.headers]);
      return context.requestId === requestId && context.method === "GET" &&
        context.headers.authorization === "Bearer local-operator" &&
        context.headers.cookie === "kratt_operator=session-1";
    },
  });
  const address = await app.listen();
  const origin = `http://127.0.0.1:${address.port}`;
  try {
    const response = await fetch(`${origin}/api/omega/candidate-review/${requestId}`, {
      headers: {
        authorization: "Bearer local-operator",
        cookie: "kratt_operator=session-1",
        "sec-fetch-site": "same-origin",
        "x-forwarded-for": "203.0.113.77",
      },
    });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.status, "HUMAN_APPROVAL_PENDING");
    for (const [key, value] of Object.entries(NO_RUNTIME)) assert.equal(body[key], value);
    assert.equal(body.nonce.requestId, requestId);
    assert.equal(body.nonceDigest, digest(NONCE_KIND, body.nonce));
    assert.equal(body.approval, undefined);
    assert.equal(Object.hasOwn(body, "candidate"), false);
    assert.equal(calls[0][0], "authorize");
    assert.equal(calls[0][1], requestId);
    assert.equal(calls[0][2], "GET");
    assert.equal(Object.isFrozen(calls[0][3]), true);
    assert.equal(calls[0][3].authorization, "Bearer local-operator");
    assert.equal(calls[0][3].cookie, "kratt_operator=session-1");
    assert.equal(calls[0][3]["sec-fetch-site"], "same-origin");
    assert.equal(Object.hasOwn(calls[0][3], "x-forwarded-for"), false);
    assert.deepEqual(calls[1], ["review", requestId]);

    const post = await fetch(`${origin}/api/omega/candidate-review/${requestId}`, { method: "POST" });
    assert.equal(post.status, 405);
    assert.equal(post.headers.get("allow"), "GET");
    assert.equal(calls.length, 2);
  } finally { await app.close(); }
});


test("candidate review endpoint rejects DNS-rebinding hosts and cross-site browser origins before authorization", async () => {
  let authorized = 0;
  let reviewed = 0;
  const app = createLocalServer({
    port: 0,
    host: "127.0.0.1",
    candidateReview: { async review() { reviewed++; return candidateReviewPacket("request-security-1"); } },
    authorizeCandidateReview: async () => { authorized++; return true; },
  });
  const address = await app.listen();
  const url = `http://127.0.0.1:${address.port}/api/omega/candidate-review/request-security-1`;
  try {
    const rebinding = await rawGet(url, { host: "attacker.example" });
    assert.equal(rebinding.status, 403);
    assert.equal(JSON.parse(rebinding.body).reason, "LOOPBACK_HOST_REQUIRED");

    const foreignOrigin = await fetch(url, { headers: { origin: "https://attacker.example" } });
    assert.equal(foreignOrigin.status, 403);
    assert.equal((await foreignOrigin.json()).reason, "ORIGIN_NOT_ALLOWED");

    const siblingPortOrigin = `http://127.0.0.1:${address.port === 65535 ? 65534 : address.port + 1}`;
    const siblingPort = await fetch(url, { headers: { origin: siblingPortOrigin } });
    assert.equal(siblingPort.status, 403);
    assert.equal((await siblingPort.json()).reason, "ORIGIN_NOT_ALLOWED");

    const crossSite = await fetch(url, { headers: { "sec-fetch-site": "cross-site" } });
    assert.equal(crossSite.status, 403);
    assert.equal((await crossSite.json()).reason, "CROSS_SITE_REQUEST_DENIED");
    assert.equal(authorized, 0);
    assert.equal(reviewed, 0);
  } finally { await app.close(); }
});

test("candidate review endpoint bounds concurrent trusted review lookups", async () => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  let calls = 0;
  const app = createLocalServer({
    port: 0,
    host: "127.0.0.1",
    candidateReview: { async review(requestId) { calls++; await gate; return candidateReviewPacket(requestId); } },
    authorizeCandidateReview: async () => true,
  });
  const address = await app.listen();
  const origin = `http://127.0.0.1:${address.port}/api/omega/candidate-review/`;
  try {
    const first = Array.from({ length: 4 }, (_, i) => fetch(`${origin}request-limit-${i}`));
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(calls, 4);
    const rejected = await fetch(`${origin}request-limit-5`);
    assert.equal(rejected.status, 429);
    assert.equal(rejected.headers.get("retry-after"), "1");
    assert.equal(calls, 4);
    release();
    const responses = await Promise.all(first);
    assert.ok(responses.every(response => response.status === 200));
  } finally { release(); await app.close(); }
});

test("candidate review endpoint denies failed authorization, malformed IDs and overbroad packets", async () => {
  const requestId = "request-review-2";
  let calls = 0;
  const app = createLocalServer({
    port: 0,
    host: "127.0.0.1",
    candidateReview: { async review() { calls++; return { ...candidateReviewPacket(requestId), approval: { signature: "secret" } }; } },
    authorizeCandidateReview: async () => false,
  });
  const address = await app.listen();
  const origin = `http://127.0.0.1:${address.port}`;
  try {
    const unauthorized = await fetch(`${origin}/api/omega/candidate-review/${requestId}`);
    assert.equal(unauthorized.status, 403);
    assert.equal(calls, 0);

    const malformed = await fetch(`${origin}/api/omega/candidate-review/%20bad%20`);
    assert.equal(malformed.status, 400);
    assert.equal(calls, 0);

    const invalidPacketApp = createLocalServer({
      port: 0,
      host: "127.0.0.1",
      candidateReview: { async review() { return { ...candidateReviewPacket(requestId), approval: { signature: "secret" } }; } },
      authorizeCandidateReview: async () => true,
    });
    const second = await invalidPacketApp.listen();
    try {
      const invalid = await fetch(`http://127.0.0.1:${second.port}/api/omega/candidate-review/${requestId}`);
      assert.equal(invalid.status, 409);
      const textBody = await invalid.text();
      assert.equal(textBody.includes("secret"), false);
      assert.equal(textBody.includes("approval"), false);
    } finally { await invalidPacketApp.close(); }
  } finally { await app.close(); }
});


test("federation API exposes read-only candidate pins and blocks unauthenticated refresh", async () => {
  const app = createLocalServer({ port: 0, host: "127.0.0.1" });
  const address = await app.listen();
  const origin = "http://127.0.0.1:" + address.port;
  try {
    const response = await fetch(origin + "/api/jackbot/federation/v25.6");
    assert.equal(response.status, 200);
    const snapshot = await response.json();
    assert.equal(snapshot.mode, "READ_ONLY_EVIDENCE_RECONCILIATION");
    assert.equal(snapshot.externalWrites, false);
    assert.equal(snapshot.runtimeAuthority, "NONE");
    assert.equal(snapshot.productionAdmission, "DENY");
    assert.equal(snapshot.pins.repositories.github.repositoryId, "1440426380");
    assert.equal(snapshot.pins.repositories.gitlab.repositoryId, "86121543");
    assert.equal(snapshot.summary.verifiedProviderObservations, 0);

    const blocked = await fetch(origin + "/api/jackbot/federation/v25.6/reconcile", {
      method: "POST",
    });
    assert.equal(blocked.status, 403);
    assert.equal((await blocked.json()).reason, "FEDERATION_RECONCILIATION_UNAUTHORIZED");

    const mutation = await fetch(origin + "/api/jackbot/federation/v25.6", {
      method: "POST",
    });
    assert.equal(mutation.status, 405);
    assert.equal((await mutation.json()).reason, "READ_ONLY_ROUTE");
  } finally {
    await app.close();
  }
});


test("GOLIATH registry sink opt-in is distinct from verified GitHub/GitLab provider connectivity", async () => {
  const registryWriter = {
    async recordObservation() { throw new Error("no provider observations expected"); },
    async recordPair() { throw new Error("no provider pair expected"); },
  };
  const app = createLocalServer({
    port: 0,
    host: "127.0.0.1",
    federationRegistryWriter: registryWriter,
  });
  const address = await app.listen();
  try {
    const response = await fetch("http://127.0.0.1:" + address.port + "/api/jackbot/federation/v25.6");
    assert.equal(response.status, 200);
    const snapshot = await response.json();
    assert.equal(snapshot.goliathRegistryConfigured, true);
    assert.equal(snapshot.externalEvidenceRegistryWrites, true);
    assert.equal(snapshot.externalConnections, false);
    assert.equal(snapshot.status, "UNCONFIGURED");
    assert.equal(snapshot.externalWrites, false);
    assert.equal(snapshot.runtimeAuthority, "NONE");
    assert.equal(snapshot.productionAdmission, "DENY");
  } finally {
    await app.close();
  }
});
