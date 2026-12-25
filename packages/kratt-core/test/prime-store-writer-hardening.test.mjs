import test from "node:test";
import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import {
  mkdtemp, mkdir, readFile, rm, symlink, rename, writeFile, lstat,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PrimeStore } from "../src/prime-store.mjs";

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "primestore-writer-hardening-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return { root, path: join(root, "journal.ndjson") };
}
async function append(path, id = "one", value = { count: 1 }) {
  const store = new PrimeStore({ path });
  return store.put({ idempotencyKey: id, key: "test.record", value });
}
async function verify(path) {
  const store = new PrimeStore({ path });
  try { return await store.verify(); }
  finally { await store.close(); }
}

test("append creates a missing journal, verifies descriptor read-back, and preserves v1 ordering", async t => {
  const f = await fixture(t);
  const result = await append(f.path);
  assert.equal(result.ok, true);
  assert.equal(result.duplicate, false);
  assert.equal(result.sequence, 1);
  const report = await verify(f.path);
  assert.equal(report.count, 1);
  const entry = JSON.parse((await readFile(f.path, "utf8")).trimEnd());
  assert.deepEqual(Object.keys(entry), ["sequence", "id", "key", "value", "previousHash", "hash"]);
  assert.equal(entry.sequence, 1);
  assert.equal(entry.id, "one");
});

test("writer rejects a symlinked journal path without changing its target", async t => {
  const f = await fixture(t);
  const target = join(f.root, "target.ndjson");
  await append(target);
  const before = await readFile(target);
  const link = join(f.root, "linked-journal.ndjson");
  await symlink(target, link);
  const store = new PrimeStore({ path: link });
  await assert.rejects(store.put({
    idempotencyKey: "blocked", key: "test.record", value: { blocked: true },
  }), /STORE_FILE_TYPE_REJECTED|STORE_FILE_IDENTITY_CHANGED/);
  assert.deepEqual(await readFile(target), before);
  assert.equal((await verify(target)).count, 1);
});

test("writer rejects a directory as the journal target", async t => {
  const f = await fixture(t);
  const store = new PrimeStore({ path: f.root });
  await assert.rejects(store.put({
    idempotencyKey: "blocked", key: "test.record", value: 1,
  }), /STORE_FILE_TYPE_REJECTED/);
});

test("writer detects same-content inode replacement after store open", async t => {
  const f = await fixture(t);
  await append(f.path);
  const store = new PrimeStore({ path: f.path });
  await store.open();
  const original = await readFile(f.path);
  const moved = join(f.root, "original.ndjson");
  await rename(f.path, moved);
  await writeFile(f.path, original);
  const replacementBefore = await readFile(f.path);
  const oldBefore = await readFile(moved);
  await assert.rejects(store.put({
    idempotencyKey: "blocked", key: "test.record", value: { redirected: true },
  }), /STORE_FILE_IDENTITY_CHANGED/);
  assert.deepEqual(await readFile(f.path), replacementBefore);
  assert.deepEqual(await readFile(moved), oldBefore);
  assert.equal((await verify(f.path)).count, 1);
});

test("writer refuses a pre-existing malformed/stale lock and preserves both files", async t => {
  const f = await fixture(t);
  await append(f.path);
  const journalBefore = await readFile(f.path);
  const lockPath = f.path + ".writer-lock";
  const lockContents = Buffer.from("not-json; stale locks are not auto-deleted");
  await writeFile(lockPath, lockContents, { mode: 0o600 });
  const store = new PrimeStore({ path: f.path });
  await assert.rejects(store.put({
    idempotencyKey: "blocked", key: "test.record", value: { blocked: true },
  }), /STORE_WRITER_LOCKED/);
  assert.deepEqual(await readFile(f.path), journalBefore);
  assert.deepEqual(await readFile(lockPath), lockContents);
});

test("independent stale writer refuses a changed journal head and a fresh writer can continue", async t => {
  const f = await fixture(t);
  await append(f.path);
  const first = new PrimeStore({ path: f.path });
  const stale = new PrimeStore({ path: f.path });
  await Promise.all([first.open(), stale.open()]);
  await first.put({ idempotencyKey: "two", key: "test.record", value: { count: 2 } });
  await assert.rejects(stale.put({
    idempotencyKey: "three", key: "test.record", value: { count: 3 },
  }), /STORE_JOURNAL_CHANGED/);
  const fresh = new PrimeStore({ path: f.path });
  await fresh.put({ idempotencyKey: "three", key: "test.record", value: { count: 3 } });
  assert.equal((await verify(f.path)).count, 3);
});

test("idempotency survives a PrimeStore process-style reopen without another append", async t => {
  const f = await fixture(t);
  await append(f.path, "same-id", { version: 1 });
  const before = await readFile(f.path);
  const reopened = new PrimeStore({ path: f.path });
  const result = await reopened.put({
    idempotencyKey: "same-id", key: "test.record", value: { version: 999 },
  });
  assert.equal(result.ok, true);
  assert.equal(result.duplicate, true);
  assert.deepEqual(await readFile(f.path), before);
  assert.equal((await verify(f.path)).count, 1);
});

test("writer detects a journal pathname replaced with a symlink after open", async t => {
  const f = await fixture(t);
  await append(f.path);
  const store = new PrimeStore({ path: f.path });
  await store.open();
  const saved = join(f.root, "saved.ndjson");
  await rename(f.path, saved);
  const target = join(f.root, "other.ndjson");
  await append(target, "other", { other: true });
  const targetBefore = await readFile(target);
  await symlink(target, f.path);
  await assert.rejects(store.put({
    idempotencyKey: "blocked", key: "test.record", value: { blocked: true },
  }), /STORE_FILE_TYPE_REJECTED|STORE_FILE_IDENTITY_CHANGED/);
  assert.deepEqual(await readFile(target), targetBefore);
  assert.equal((await verify(saved)).count, 1);
});

test("lock target is absent after successful owned cleanup", async t => {
  const f = await fixture(t);
  await append(f.path);
  await assert.rejects(lstat(f.path + ".writer-lock"), { code: "ENOENT" });
  assert.equal((await verify(f.path)).count, 1);
});

test("new journal creation does not follow an externally created file after the store opened missing", async t => {
  const f = await fixture(t);
  const store = new PrimeStore({ path: f.path });
  await store.open(); // The journal is absent at this exact point.
  await writeFile(f.path, "");
  const before = await readFile(f.path);
  await assert.rejects(store.put({
    idempotencyKey: "blocked", key: "test.record", value: { redirected: true },
  }), /STORE_FILE_IDENTITY_CHANGED/);
  assert.deepEqual(await readFile(f.path), before);
});


test("writer rejects symlinked parent directories before creating a journal", async t => {
  const f = await fixture(t);
  const targetDir = join(f.root, "actual-state");
  const linkedDir = join(f.root, "linked-state");
  await mkdir(targetDir);
  await symlink(targetDir, linkedDir);
  const journal = join(linkedDir, "journal.ndjson");
  const store = new PrimeStore({ path: journal });
  await assert.rejects(store.put({
    idempotencyKey: "blocked", key: "test.record", value: { blocked: true },
  }), /STORE_PARENT_DIRECTORY_TYPE_REJECTED/);
  await assert.rejects(lstat(join(targetDir, "journal.ndjson")), { code: "ENOENT" });
});

test("writer preserves a symlinked lock path and does not follow or unlink it", async t => {
  const f = await fixture(t);
  await append(f.path);
  const journalBefore = await readFile(f.path);
  const lockTarget = join(f.root, "external-lock-target");
  const lockContents = Buffer.from("foreign-lock-remains-owned-by-other-process");
  await writeFile(lockTarget, lockContents);
  const lockPath = f.path + ".writer-lock";
  await symlink(lockTarget, lockPath);
  const store = new PrimeStore({ path: f.path });
  await assert.rejects(store.put({
    idempotencyKey: "blocked", key: "test.record", value: { blocked: true },
  }), /STORE_WRITER_LOCKED/);
  assert.deepEqual(await readFile(f.path), journalBefore);
  assert.deepEqual(await readFile(lockTarget), lockContents);
  assert.equal((await lstat(lockPath)).isSymbolicLink(), true);
});


test("non-regular FIFO journal target is rejected without blocking the audit/writer process", async t => {
  if (process.platform !== "linux") return t.skip("FIFO non-blocking semantics are validated on Linux");
  const f = await fixture(t);
  const fifo = join(f.root, "journal.fifo");
  const created = spawnSync("mkfifo", [fifo], { encoding: "utf8" });
  assert.equal(created.status, 0, created.stderr || created.error?.message);
  const moduleUrl = new URL("../src/prime-store.mjs", import.meta.url).href;
  const script = [
    'import { PrimeStore } from ' + JSON.stringify(moduleUrl) + ';',
    'const store = new PrimeStore({ path: ' + JSON.stringify(fifo) + ' });',
    'try { await store.open(); process.exitCode = 2; }',
    'catch (error) { process.exitCode = error.message === "STORE_FILE_TYPE_REJECTED" ? 0 : 3; }',
  ].join("\n");
  const child = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    encoding: "utf8",
    timeout: 2000,
  });
  assert.equal(child.error, undefined, child.error?.message);
  assert.equal(child.status, 0, child.stderr || child.stdout);
});


test("simultaneous independent writers cannot fork the journal hash chain", async t => {
  const f = await fixture(t);
  await append(f.path, "seed", { sequence: 1 });
  const left = new PrimeStore({ path: f.path });
  const right = new PrimeStore({ path: f.path });
  await Promise.all([left.open(), right.open()]);

  const attempts = await Promise.allSettled([
    left.put({ idempotencyKey: "left", key: "test.record", value: { writer: "left" } }),
    right.put({ idempotencyKey: "right", key: "test.record", value: { writer: "right" } }),
  ]);
  const successes = attempts.filter(result => result.status === "fulfilled");
  const failures = attempts.filter(result => result.status === "rejected");
  assert.equal(successes.length, 1, "only one writer using the same starting snapshot may append");
  assert.equal(failures.length, 1, "the losing stale writer must fail closed");
  assert.match(failures[0].reason.message, /STORE_WRITER_LOCKED|STORE_JOURNAL_CHANGED/);

  const verifier = new PrimeStore({ path: f.path });
  const entries = await verifier.readAll();
  assert.equal(entries.length, 2);
  const winner = attempts[0].status === "fulfilled" ? "left" : "right";
  assert.deepEqual(entries.map(entry => entry.id), ["seed", winner]);
  assert.equal((await verifier.verify()).ok, true);
});


test("eight independent writers starting from one snapshot produce exactly one append", async t => {
  const f = await fixture(t);
  await append(f.path, "seed", { sequence: 1 });
  const writers = Array.from({ length: 8 }, (_, index) => new PrimeStore({ path: f.path }));
  await Promise.all(writers.map(writer => writer.open()));
  const outcomes = await Promise.allSettled(writers.map((writer, index) =>
    writer.put({
      idempotencyKey: "parallel-" + index,
      key: "test.record",
      value: { writer: index },
    })
  ));
  const successes = outcomes.filter(outcome => outcome.status === "fulfilled");
  const failures = outcomes.filter(outcome => outcome.status === "rejected");
  assert.equal(successes.length, 1);
  assert.equal(failures.length, 7);
  for (const failure of failures) {
    assert.match(failure.reason.message, /STORE_WRITER_LOCKED|STORE_JOURNAL_CHANGED/);
  }
  const verifier = new PrimeStore({ path: f.path });
  const entries = await verifier.readAll();
  assert.equal(entries.length, 2);
  assert.equal(new Set(entries.map(entry => entry.sequence)).size, 2);
  assert.equal(new Set(entries.map(entry => entry.hash)).size, 2);
  assert.equal((await verifier.verify()).ok, true);
});

test("writer removes only its valid owner-token lock after a pre-append size denial", async t => {
  const f = await fixture(t);
  const store = new PrimeStore({ path: f.path, limits: { maxRecordBytes: 16 } });
  await assert.rejects(store.put({
    idempotencyKey: "too-large",
    key: "test.record",
    value: { payload: "this record is deliberately larger than the configured test limit" },
  }), /STORE_JOURNAL_RECORD_SIZE_LIMIT/);
  await assert.rejects(lstat(f.path + ".writer-lock"), { code: "ENOENT" });
  await assert.rejects(lstat(f.path), { code: "ENOENT" });
});


test("single writer serializes concurrent appends in call order and preserves every hash link", async t => {
  const f = await fixture(t);
  const store = new PrimeStore({ path: f.path });
  const results = await Promise.all(Array.from({ length: 12 }, (_, index) =>
    store.put({
      idempotencyKey: "serial-" + index,
      key: "test.record",
      value: { index },
    })
  ));
  assert.equal(results.every(result => result.ok && !result.duplicate), true);
  assert.deepEqual(results.map(result => result.sequence), Array.from({ length: 12 }, (_, index) => index + 1));
  const verifier = new PrimeStore({ path: f.path });
  const entries = await verifier.readAll();
  assert.equal(entries.length, 12);
  assert.deepEqual(entries.map(entry => entry.id), Array.from({ length: 12 }, (_, index) => "serial-" + index));
  assert.equal((await verifier.verify()).count, 12);
  await assert.rejects(lstat(f.path + ".writer-lock"), { code: "ENOENT" });
});

test("same-instance concurrent duplicate idempotency requests append only one record", async t => {
  const f = await fixture(t);
  const store = new PrimeStore({ path: f.path });
  const outcomes = await Promise.all(Array.from({ length: 10 }, () =>
    store.put({
      idempotencyKey: "one-idempotency-key",
      key: "test.record",
      value: { stable: true },
    })
  ));
  assert.equal(outcomes.filter(result => !result.duplicate).length, 1);
  assert.equal(outcomes.filter(result => result.duplicate).length, 9);
  assert.equal((await new PrimeStore({ path: f.path }).verify()).count, 1);
});
