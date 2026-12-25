import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PrimeStore } from "../src/prime-store.mjs";

async function fixture(t, limits) {
  const dir = await mkdtemp(join(tmpdir(), "primestore-integrity-"));
  const path = join(dir, "journal.ndjson");
  t.after(() => rm(dir, { recursive: true, force: true }));
  return { dir, path, store: new PrimeStore({ path, limits }) };
}
async function validJournal(path, values = [{ ok: true }]) {
  const store = new PrimeStore({ path });
  for (let index = 0; index < values.length; index++) {
    await store.put({ idempotencyKey: "entry-" + (index + 1), key: "test.value", value: values[index] });
  }
  return readFile(path);
}
async function assertJournalRejected(path, pattern = /STORE_JOURNAL_/) {
  await assert.rejects(new PrimeStore({ path }).verify(), pattern);
}

test("accepts empty journal, canonical LF, canonical CRLF and a valid newline-less tail", async t => {
  const f = await fixture(t);
  await writeFile(f.path, "");
  assert.deepEqual(await f.store.verify(), { ok: true, count: 0, headHash: "0".repeat(64) });
  const lf = await validJournal(join(f.dir, "lf.ndjson"));
  await writeFile(f.path, lf);
  assert.equal((await new PrimeStore({ path: f.path }).verify()).count, 1);
  await writeFile(f.path, lf.toString("utf8").replace(/\n/g, "\r\n"));
  assert.equal((await new PrimeStore({ path: f.path }).verify()).count, 1);
  await writeFile(f.path, lf.toString("utf8").replace(/\n$/, ""));
  assert.equal((await new PrimeStore({ path: f.path }).verify()).count, 1);
});

test("rejects blank lines and malformed or truncated records", async t => {
  const f = await fixture(t);
  const raw = await validJournal(join(f.dir, "valid.ndjson"));
  const text = raw.toString("utf8");
  await writeFile(f.path, text.replace(/\n$/, "\n\n"));
  await assertJournalRejected(f.path, /STORE_JOURNAL_CORRUPT/);
  await writeFile(f.path, text.slice(0, -3));
  await assertJournalRejected(f.path);
});

test("rejects duplicate JSON properties", async t => {
  const f = await fixture(t);
  const raw = await validJournal(join(f.dir, "valid.ndjson"));
  const text = raw.toString("utf8").trimEnd();
  await writeFile(f.path, text.replace('"sequence":1', '"sequence":1,"sequence":1'));
  await assertJournalRejected(f.path, /STORE_JOURNAL_CORRUPT/);
});

test("rejects unknown journal envelope properties even when the hash is unchanged", async t => {
  const f = await fixture(t);
  const raw = await validJournal(join(f.dir, "valid.ndjson"));
  const entry = JSON.parse(raw.toString("utf8"));
  entry.unexpected = "not covered by the v1 envelope";
  await writeFile(f.path, JSON.stringify(entry) + "\n");
  await assertJournalRejected(f.path, /STORE_JOURNAL_INTEGRITY_FAILURE/);
});

test("rejects invalid sequence, previous hash, value modification and hash chain", async t => {
  const f = await fixture(t);
  const raw = await validJournal(join(f.dir, "valid.ndjson"), [{ first: true }, { second: true }]);
  const entries = raw.toString("utf8").trimEnd().split("\n").map(line => JSON.parse(line));
  entries[1].sequence = 9;
  await writeFile(f.path, entries.map(entry => JSON.stringify(entry)).join("\n") + "\n");
  await assertJournalRejected(f.path);
  entries[1].sequence = 2;
  entries[1].previousHash = "f".repeat(64);
  await writeFile(f.path, entries.map(entry => JSON.stringify(entry)).join("\n") + "\n");
  await assertJournalRejected(f.path);
  entries[1].previousHash = JSON.parse(raw.toString("utf8").split("\n")[0]).hash;
  entries[1].value.second = false;
  await writeFile(f.path, entries.map(entry => JSON.stringify(entry)).join("\n") + "\n");
  await assertJournalRejected(f.path);
  await writeFile(f.path, raw.subarray(0, raw.length - 2));
  await assertJournalRejected(f.path);
});

test("enforces configurable journal, record, entry and value-depth bounds", async t => {
  const f = await fixture(t);
  const raw = await validJournal(join(f.dir, "valid.ndjson"), [{ nested: { deep: true } }, { n: 2 }]);
  await writeFile(f.path, raw);
  await assert.rejects(new PrimeStore({ path: f.path, limits: { maxJournalBytes: raw.length - 1 } }).verify(),
    /STORE_JOURNAL_SIZE_LIMIT/);
  await assert.rejects(new PrimeStore({ path: f.path, limits: { maxRecordBytes: 8 } }).verify(),
    /STORE_JOURNAL_RECORD_SIZE_LIMIT/);
  await assert.rejects(new PrimeStore({ path: f.path, limits: { maxEntries: 1 } }).verify(),
    /STORE_JOURNAL_ENTRY_LIMIT/);
  await assert.rejects(new PrimeStore({ path: f.path, limits: { maxValueDepth: 1 } }).verify(),
    /STORE_VALUE_DEPTH_LIMIT/);
  await assert.rejects(new PrimeStore({ path: join(f.dir, "deep.ndjson"), limits: { maxValueDepth: 1 } })
    .put({ idempotencyKey: "deep", key: "test.value", value: { nested: { deep: true } } }),
    /STORE_VALUE_DEPTH_LIMIT/);
});

test("read-only mode opens an existing regular file only and cannot append", async t => {
  const f = await fixture(t);
  await validJournal(f.path);
  const before = await readFile(f.path);
  const store = new PrimeStore({ path: f.path, readOnly: true });
  try {
    await store.open();
    assert.equal((await store.verify()).count, 1);
    await assert.rejects(store.put({ idempotencyKey: "forbidden", key: "test.value", value: 1 }),
      /STORE_READ_ONLY/);
    assert.deepEqual(await readFile(f.path), before);
  } finally { await store.close(); }
  assert.equal((await new PrimeStore({ path: f.path }).verify()).count, 1);
});

test("read-only mode rejects a missing journal without creating it", async t => {
  const f = await fixture(t);
  const missing = join(f.dir, "missing.ndjson");
  const store = new PrimeStore({ path: missing, readOnly: true });
  await assert.rejects(store.open(), /STORE_FILE_NOT_FOUND/);
  await assert.rejects(readFile(missing), { code: "ENOENT" });
});

test("append after a newline-less final record preserves both records", async t => {
  const f = await fixture(t);
  const raw = await validJournal(f.path);
  await writeFile(f.path, raw.subarray(0, raw.length - 1));
  const store = new PrimeStore({ path: f.path });
  await store.put({ idempotencyKey: "second", key: "test.value", value: { second: true } });
  assert.equal((await new PrimeStore({ path: f.path }).verify()).count, 2);
});

test("journal verification is deterministic and read-only", async t => {
  const f = await fixture(t);
  const valid = await validJournal(f.path);
  await writeFile(f.path, valid.toString("utf8").replace('"ok":true', '"ok":false'));
  const before = await readFile(f.path);
  const outcomes = await Promise.all([
    new PrimeStore({ path: f.path }).verify().then(() => "PASS", error => error.message),
    new PrimeStore({ path: f.path }).verify().then(() => "PASS", error => error.message),
  ]);
  assert.equal(outcomes[0], outcomes[1]);
  assert.notEqual(outcomes[0], "PASS");
  assert.deepEqual(await readFile(f.path), before);
});

test("rejects reordered envelope fields", async t => {
  const f = await fixture(t);
  const raw = await validJournal(join(f.dir, "valid.ndjson"));
  const entry = JSON.parse(raw.toString("utf8"));
  const reordered = JSON.stringify({
    hash: entry.hash, sequence: entry.sequence, id: entry.id, key: entry.key,
    value: entry.value, previousHash: entry.previousHash,
  }) + "\n";
  await writeFile(f.path, reordered);
  await assertJournalRejected(f.path, /STORE_JOURNAL_INTEGRITY_FAILURE/);
});

test("rejects cyclic values without recursing indefinitely or appending", async t => {
  const f = await fixture(t);
  const value = {};
  value.self = value;
  await assert.rejects(
    f.store.put({ idempotencyKey: "cycle", key: "test.value", value }),
    /STORE_VALUE_CYCLE/
  );
  await assert.rejects(readFile(f.path), { code: "ENOENT" });
});
