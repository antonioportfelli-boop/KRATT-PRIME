/** PrimeStore v1: append-only, hash-chained local journal. Hash chaining is tamper evidence, not a signature or encryption. */
import { constants } from "node:fs";
import { open as openFile, readFile, mkdir, unlink, lstat } from "node:fs/promises";
import { dirname } from "node:path";
import { createHash } from "node:crypto";
import { TextDecoder } from "node:util";

const digest = value => createHash("sha256").update(value).digest("hex");
const canonical = value => JSON.stringify(value);
const validKey = value => typeof value === "string" && /^[A-Za-z0-9._:-]{1,128}$/.test(value);
const ENVELOPE_KEYS = ["sequence", "id", "key", "value", "previousHash", "hash"];
export const PRIMESTORE_DEFAULT_LIMITS = Object.freeze({
  maxJournalBytes: 256 * 1024 * 1024,
  maxRecordBytes: 16 * 1024 * 1024,
  maxEntries: 1_000_000,
  maxValueDepth: 128,
});

function fail(code) { throw new Error(code); }
function exactKeys(value, expected) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const actual = Object.keys(value);
  return actual.length === expected.length && actual.every((key, index) => key === expected[index]);
}
function assertValueDepth(value, maximum) {
  const ancestors = new WeakSet();
  const pending = [{ current: value, depth: 0, leaving: false }];
  while (pending.length) {
    const item = pending.pop();
    const current = item.current;
    if (item.leaving) {
      ancestors.delete(current);
      continue;
    }
    if (item.depth > maximum) fail("STORE_VALUE_DEPTH_LIMIT");
    if (current && typeof current === "object") {
      if (ancestors.has(current)) fail("STORE_VALUE_CYCLE");
      ancestors.add(current);
      pending.push({ current, depth: item.depth, leaving: true });
      for (const child of Object.values(current)) {
        pending.push({ current: child, depth: item.depth + 1, leaving: false });
      }
    }
  }
}
function normalizeLimits(limits = {}) {
  if (!limits || typeof limits !== "object" || Array.isArray(limits)) {
    throw new TypeError("STORE_LIMITS_INVALID");
  }
  const result = { ...PRIMESTORE_DEFAULT_LIMITS, ...limits };
  for (const [key, value] of Object.entries(result)) {
    if (!Object.hasOwn(PRIMESTORE_DEFAULT_LIMITS, key) ||
        !Number.isSafeInteger(value) || value < 1) {
      throw new TypeError("STORE_LIMITS_INVALID");
    }
  }
  return Object.freeze(result);
}

function verifyJournal(raw, limits) {
  const bytes = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
  if (bytes.byteLength > limits.maxJournalBytes) fail("STORE_JOURNAL_SIZE_LIMIT");
  let text;
  try { text = new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
  catch { fail("STORE_JOURNAL_CORRUPT"); }

  if (text === "") return { sequence: 0, head: "0".repeat(64), ids: new Set(), entries: [] };
  const lines = text.split("\n");
  if (lines.at(-1) === "") lines.pop();
  let previous = "0".repeat(64), sequence = 0;
  const ids = new Set(), entries = [];

  for (let line of lines) {
    // Historical CRLF journals stay readable; the bytes are never rewritten.
    if (line.endsWith("\r")) line = line.slice(0, -1);
    if (line.length === 0 || line.includes("\r")) fail("STORE_JOURNAL_CORRUPT");
    if (Buffer.byteLength(line, "utf8") > limits.maxRecordBytes) {
      fail("STORE_JOURNAL_RECORD_SIZE_LIMIT");
    }
    let entry;
    try { entry = JSON.parse(line); }
    catch { fail("STORE_JOURNAL_CORRUPT"); }
    let serialized;
    try { serialized = canonical(entry); }
    catch { fail("STORE_JOURNAL_CORRUPT"); }
    // Canonical equality rejects duplicate JSON properties, unexpected whitespace
    // and reordered/non-canonical encodings before trusting a parsed object.
    if (serialized !== line) fail("STORE_JOURNAL_CORRUPT");

    if (!exactKeys(entry, ENVELOPE_KEYS) ||
        !Number.isSafeInteger(entry.sequence) || entry.sequence !== sequence + 1 ||
        !validKey(entry.id) || !validKey(entry.key) ||
        typeof entry.previousHash !== "string" || entry.previousHash !== previous ||
        typeof entry.hash !== "string" || !/^[0-9a-f]{64}$/.test(entry.hash) ||
        ids.has(entry.id)) {
      fail("STORE_JOURNAL_INTEGRITY_FAILURE");
    }
    assertValueDepth(entry.value, limits.maxValueDepth);
    const payload = {
      sequence: entry.sequence,
      id: entry.id,
      key: entry.key,
      value: entry.value,
      previousHash: entry.previousHash,
    };
    if (digest(canonical(payload)) !== entry.hash) fail("STORE_JOURNAL_INTEGRITY_FAILURE");
    sequence = entry.sequence;
    previous = entry.hash;
    ids.add(entry.id);
    entries.push(entry);
    if (entries.length > limits.maxEntries) fail("STORE_JOURNAL_ENTRY_LIMIT");
  }
  return { sequence, head: previous, ids, entries };
}

export class PrimeStore {
  #path;
  #tail = Promise.resolve();
  #sequence = 0;
  #head = "0".repeat(64);
  #ids = new Set();
  #loaded = false;
  #readOnly;
  #limits;
  #fileHandle = null;

  constructor({ path, readOnly = false, limits } = {}) {
    if (typeof path !== "string" || !path) throw new TypeError("STORE_PATH_REQUIRED");
    if (typeof readOnly !== "boolean") throw new TypeError("STORE_READ_ONLY_FLAG_INVALID");
    this.#path = path;
    this.#readOnly = readOnly;
    this.#limits = normalizeLimits(limits);
  }

  async #readOnlyBytes() {
    if (!this.#fileHandle) {
      let flags = constants.O_RDONLY;
      if (typeof constants.O_NOFOLLOW === "number") flags |= constants.O_NOFOLLOW;
      try { this.#fileHandle = await openFile(this.#path, flags); }
      catch (error) {
        if (error?.code === "ENOENT") fail("STORE_FILE_NOT_FOUND");
        if (error?.code === "ELOOP") fail("STORE_FILE_TYPE_REJECTED");
        throw error;
      }
      try {
        const opened = await this.#fileHandle.stat({ bigint: true });
        const pathInfo = await lstat(this.#path);
        if (!opened.isFile() || pathInfo.isSymbolicLink() || !pathInfo.isFile() ||
            String(opened.dev) !== String(pathInfo.dev) ||
            String(opened.ino) !== String(pathInfo.ino)) {
          fail("STORE_FILE_IDENTITY_CHANGED");
        }
      } catch (error) {
        await this.#fileHandle.close().catch(() => {});
        this.#fileHandle = null;
        throw error;
      }
    }

    const before = await this.#fileHandle.stat({ bigint: true });
    if (!before.isFile()) fail("STORE_FILE_TYPE_REJECTED");
    if (before.size > BigInt(this.#limits.maxJournalBytes) ||
        before.size > BigInt(Number.MAX_SAFE_INTEGER)) fail("STORE_JOURNAL_SIZE_LIMIT");
    const length = Number(before.size);
    const bytes = Buffer.alloc(length);
    let offset = 0;
    while (offset < length) {
      const { bytesRead } = await this.#fileHandle.read(bytes, offset, length - offset, offset);
      if (bytesRead < 1) fail("STORE_JOURNAL_CHANGED");
      offset += bytesRead;
    }
    const after = await this.#fileHandle.stat({ bigint: true });
    if (before.size !== after.size || before.mtimeNs !== after.mtimeNs ||
        before.ctimeNs !== after.ctimeNs) fail("STORE_JOURNAL_CHANGED");
    return bytes;
  }

  async #readRaw() {
    if (this.#readOnly) return this.#readOnlyBytes();
    let raw;
    try { raw = await readFile(this.#path); }
    catch (error) {
      if (error?.code !== "ENOENT") throw error;
      raw = Buffer.alloc(0);
    }
    if (raw.byteLength > this.#limits.maxJournalBytes) fail("STORE_JOURNAL_SIZE_LIMIT");
    return raw;
  }

  async open() {
    if (this.#loaded) return this;
    const raw = await this.#readRaw();
    const verified = verifyJournal(raw, this.#limits);
    this.#sequence = verified.sequence;
    this.#head = verified.head;
    this.#ids = verified.ids;
    this.#loaded = true;
    return this;
  }

  async #readVerifiedEntries() {
    const raw = await this.#readRaw();
    const verified = verifyJournal(raw, this.#limits);
    if (verified.sequence !== this.#sequence || verified.head !== this.#head) {
      throw new Error("STORE_JOURNAL_CHANGED");
    }
    return verified.entries;
  }

  put({ idempotencyKey, key, value } = {}) {
    if (this.#readOnly) return Promise.reject(new Error("STORE_READ_ONLY"));
    const task = this.#tail.then(async () => {
      await this.open();
      if (!validKey(idempotencyKey) || !validKey(key)) throw new TypeError("STORE_KEY_INVALID");
      assertValueDepth(value, this.#limits.maxValueDepth);
      const valueJson = canonical(value);
      if (typeof valueJson !== "string") throw new TypeError("STORE_VALUE_NOT_JSON_SERIALIZABLE");
      await mkdir(dirname(this.#path), { recursive: true });
      const lockPath = this.#path + ".writer-lock";
      let lock;
      try { lock = await openFile(lockPath, "wx", 0o600); }
      catch (error) {
        if (error?.code === "EEXIST") throw new Error("STORE_WRITER_LOCKED");
        throw error;
      }
      try {
        await lock.writeFile(canonical({ pid: process.pid, acquiredAt: new Date().toISOString() }) + "\n", "utf8");
        await lock.sync();
        await this.#readVerifiedEntries();
        if (this.#ids.has(idempotencyKey)) {
          return Object.freeze({ ok: true, duplicate: true, sequence: null });
        }
        const journalRaw = await this.#readRaw();
        const next = this.#sequence + 1;
        const payload = { sequence: next, id: idempotencyKey, key, value, previousHash: this.#head };
        const entry = { ...payload, hash: digest(canonical(payload)) };
        const record = canonical(entry);
        const appendText = (journalRaw.length && !journalRaw.toString("utf8").endsWith("\n") ? "\n" : "") +
          record + "\n";
        if (Buffer.byteLength(record, "utf8") > this.#limits.maxRecordBytes) {
          throw new Error("STORE_JOURNAL_RECORD_SIZE_LIMIT");
        }
        if (journalRaw.byteLength + Buffer.byteLength(appendText, "utf8") > this.#limits.maxJournalBytes) {
          throw new Error("STORE_JOURNAL_SIZE_LIMIT");
        }
        const file = await openFile(this.#path, "a", 0o600);
        try {
          // One append payload. Interrupted writes are never silently repaired.
          await file.writeFile(appendText, "utf8");
          await file.sync();
        } finally { await file.close(); }
        this.#sequence = next;
        this.#head = entry.hash;
        this.#ids.add(idempotencyKey);
        return Object.freeze({ ok: true, duplicate: false, sequence: next, hash: entry.hash });
      } finally {
        try { await lock.close(); }
        finally { await unlink(lockPath); }
      }
    });
    this.#tail = task.catch(() => {});
    return task;
  }

  async readAll() {
    await this.#tail;
    await this.open();
    const entries = await this.#readVerifiedEntries();
    return Object.freeze(entries.map(entry => Object.freeze({
      sequence: entry.sequence,
      id: entry.id,
      key: entry.key,
      value: entry.value,
      hash: entry.hash,
    })));
  }

  async verify() {
    const entries = await this.readAll();
    return Object.freeze({ ok: true, count: entries.length, headHash: this.#head });
  }

  async status() {
    await this.verify();
    return Object.freeze({
      loaded: true,
      entries: this.#sequence,
      headHash: this.#head,
      encrypted: false,
      remoteSync: false,
      readOnly: this.#readOnly,
    });
  }

  async close() {
    if (this.#fileHandle) {
      const handle = this.#fileHandle;
      this.#fileHandle = null;
      await handle.close();
    }
  }
}
