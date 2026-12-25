/** PrimeStore v1: append-only, hash-chained local journal. Hash chaining is tamper evidence, not a signature or encryption. */
import { constants } from "node:fs";
import { open as openFile, mkdir, unlink, lstat } from "node:fs/promises";
import { dirname, parse, resolve, join, sep } from "node:path";
import { createHash, randomUUID } from "node:crypto";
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

function identityOf(stat) {
  return Object.freeze({ dev: String(stat.dev), ino: String(stat.ino) });
}
function sameIdentity(left, right) {
  return Boolean(left && right && left.dev === right.dev && left.ino === right.ino);
}
function sameVersion(left, right) {
  return left.size === right.size && left.mtimeNs === right.mtimeNs &&
    left.ctimeNs === right.ctimeNs;
}
async function readDescriptor(handle, length) {
  if (!Number.isSafeInteger(length) || length < 0) fail("STORE_JOURNAL_SIZE_LIMIT");
  const bytes = Buffer.alloc(length);
  let offset = 0;
  while (offset < length) {
    const { bytesRead } = await handle.read(bytes, offset, length - offset, offset);
    if (bytesRead < 1) fail("STORE_JOURNAL_CHANGED");
    offset += bytesRead;
  }
  return bytes;
}
async function assertSafeDirectoryPath(directory) {
  const absolute = resolve(directory);
  const root = parse(absolute).root;
  let current = root;
  const parts = absolute.slice(root.length).split(sep).filter(Boolean);
  for (const part of parts) {
    current = join(current, part);
    let info;
    try { info = await lstat(current); }
    catch (error) {
      if (error?.code === "ENOENT") return;
      throw error;
    }
    if (info.isSymbolicLink() || !info.isDirectory()) {
      fail("STORE_PARENT_DIRECTORY_TYPE_REJECTED");
    }
  }
}
async function releaseOwnedLock(lockPath, lock, ownerToken) {
  // Keep the original descriptor open until after unlink so its inode cannot be
  // recycled between the ownership check and pathname removal.
  try {
    const opened = await lock.stat({ bigint: true });
    if (!opened.isFile() || opened.size > 2048n) {
      fail("STORE_WRITER_LOCK_IDENTITY_CHANGED");
    }

    await assertSafeDirectoryPath(dirname(lockPath));
    let current;
    try { current = await lstat(lockPath); }
    catch { fail("STORE_WRITER_LOCK_IDENTITY_CHANGED"); }
    if (current.isSymbolicLink() || !current.isFile() ||
        !sameIdentity(identityOf(opened), identityOf(current))) {
      fail("STORE_WRITER_LOCK_IDENTITY_CHANGED");
    }

    let verifyFlags = constants.O_RDONLY;
    if (typeof constants.O_NOFOLLOW === "number") verifyFlags |= constants.O_NOFOLLOW;
    if (typeof constants.O_NONBLOCK === "number") verifyFlags |= constants.O_NONBLOCK;
    let verifier;
    try { verifier = await openFile(lockPath, verifyFlags); }
    catch { fail("STORE_WRITER_LOCK_IDENTITY_CHANGED"); }
    try {
      const verifierStat = await verifier.stat({ bigint: true });
      if (!verifierStat.isFile() ||
          !sameIdentity(identityOf(opened), identityOf(verifierStat)) ||
          verifierStat.size > 2048n) {
        fail("STORE_WRITER_LOCK_IDENTITY_CHANGED");
      }
      const bytes = await readDescriptor(verifier, Number(verifierStat.size));
      const metadata = JSON.parse(bytes.toString("utf8"));
      if (metadata.ownerToken !== ownerToken) fail("STORE_WRITER_LOCK_IDENTITY_CHANGED");
      const afterRead = await verifier.stat({ bigint: true });
      if (!sameVersion(verifierStat, afterRead)) fail("STORE_WRITER_LOCK_IDENTITY_CHANGED");
    } catch (error) {
      if (error?.message === "STORE_WRITER_LOCK_IDENTITY_CHANGED") throw error;
      fail("STORE_WRITER_LOCK_IDENTITY_CHANGED");
    } finally {
      await verifier.close();
    }

    await assertSafeDirectoryPath(dirname(lockPath));
    let finalPathInfo;
    try { finalPathInfo = await lstat(lockPath); }
    catch { fail("STORE_WRITER_LOCK_IDENTITY_CHANGED"); }
    if (finalPathInfo.isSymbolicLink() || !finalPathInfo.isFile() ||
        !sameIdentity(identityOf(opened), identityOf(finalPathInfo))) {
      fail("STORE_WRITER_LOCK_IDENTITY_CHANGED");
    }
    await unlink(lockPath);
  } finally {
    await lock.close();
  }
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
  #identity;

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
      if (typeof constants.O_NONBLOCK === "number") flags |= constants.O_NONBLOCK;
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
            !sameIdentity(identityOf(opened), identityOf(pathInfo))) {
          fail("STORE_FILE_IDENTITY_CHANGED");
        }
        this.#identity = identityOf(opened);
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
    const bytes = await readDescriptor(this.#fileHandle, length);
    const after = await this.#fileHandle.stat({ bigint: true });
    if (!sameVersion(before, after)) fail("STORE_JOURNAL_CHANGED");
    return bytes;
  }

  async #readRaw() {
    if (this.#readOnly) return this.#readOnlyBytes();
    let handle;
    let flags = constants.O_RDONLY;
    if (typeof constants.O_NOFOLLOW === "number") flags |= constants.O_NOFOLLOW;
    if (typeof constants.O_NONBLOCK === "number") flags |= constants.O_NONBLOCK;
    try { handle = await openFile(this.#path, flags); }
    catch (error) {
      if (error?.code === "ENOENT") {
        if (this.#identity && this.#identity !== null) fail("STORE_FILE_IDENTITY_CHANGED");
        if (this.#identity === undefined) this.#identity = null;
        return Buffer.alloc(0);
      }
      if (error?.code === "ELOOP" || error?.code === "ENOTDIR") fail("STORE_FILE_TYPE_REJECTED");
      throw error;
    }
    try {
      const before = await handle.stat({ bigint: true });
      let pathInfo;
      try { pathInfo = await lstat(this.#path); }
      catch { fail("STORE_FILE_IDENTITY_CHANGED"); }
      if (!before.isFile() || !pathInfo.isFile()) fail("STORE_FILE_TYPE_REJECTED");
      if (pathInfo.isSymbolicLink() || !sameIdentity(identityOf(before), identityOf(pathInfo))) {
        fail("STORE_FILE_IDENTITY_CHANGED");
      }
      const currentIdentity = identityOf(before);
      if (this.#identity === null ||
          (this.#identity && !sameIdentity(this.#identity, currentIdentity))) {
        fail("STORE_FILE_IDENTITY_CHANGED");
      }
      if (before.size > BigInt(this.#limits.maxJournalBytes) ||
          before.size > BigInt(Number.MAX_SAFE_INTEGER)) fail("STORE_JOURNAL_SIZE_LIMIT");
      const raw = await readDescriptor(handle, Number(before.size));
      const after = await handle.stat({ bigint: true });
      if (!sameVersion(before, after)) fail("STORE_JOURNAL_CHANGED");
      this.#identity = currentIdentity;
      return raw;
    } finally {
      await handle.close();
    }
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
      await assertSafeDirectoryPath(dirname(this.#path));
      await mkdir(dirname(this.#path), { recursive: true });
      await assertSafeDirectoryPath(dirname(this.#path));
      const lockPath = this.#path + ".writer-lock";
      const lockOwnerToken = randomUUID();
      let lock;
      try {
        let lockFlags = constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL;
        if (typeof constants.O_NOFOLLOW === "number") lockFlags |= constants.O_NOFOLLOW;
        if (typeof constants.O_NONBLOCK === "number") lockFlags |= constants.O_NONBLOCK;
        lock = await openFile(lockPath, lockFlags, 0o600);
      } catch (error) {
        if (error?.code === "EEXIST" || error?.code === "ELOOP") {
          throw new Error("STORE_WRITER_LOCKED");
        }
        throw error;
      }
      try {
        await lock.writeFile(canonical({
          pid: process.pid,
          acquiredAt: new Date().toISOString(),
          ownerToken: lockOwnerToken,
        }) + "\n", "utf8");
        await lock.sync();
        await this.#readVerifiedEntries();
        if (this.#ids.has(idempotencyKey)) {
          return Object.freeze({ ok: true, duplicate: true, sequence: null });
        }
        const journalRaw = await this.#readRaw();
        const current = verifyJournal(journalRaw, this.#limits);
        if (current.sequence !== this.#sequence || current.head !== this.#head) {
          fail("STORE_JOURNAL_CHANGED");
        }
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

        let appendFlags = constants.O_RDWR | constants.O_APPEND;
        if (this.#identity === null) appendFlags |= constants.O_CREAT | constants.O_EXCL;
        if (typeof constants.O_NOFOLLOW === "number") appendFlags |= constants.O_NOFOLLOW;
        if (typeof constants.O_NONBLOCK === "number") appendFlags |= constants.O_NONBLOCK;
        let file;
        try { file = await openFile(this.#path, appendFlags, 0o600); }
        catch (error) {
          if (error?.code === "ELOOP" || error?.code === "EISDIR" || error?.code === "ENOTDIR" ||
              error?.code === "EEXIST" || error?.code === "ENOENT") {
            fail("STORE_FILE_IDENTITY_CHANGED");
          }
          throw error;
        }
        try {
          const before = await file.stat({ bigint: true });
          let pathInfo;
          try { pathInfo = await lstat(this.#path); }
          catch { fail("STORE_FILE_IDENTITY_CHANGED"); }
          const openedIdentity = identityOf(before);
          if (!before.isFile() || !pathInfo.isFile()) fail("STORE_FILE_TYPE_REJECTED");
          if (pathInfo.isSymbolicLink() || !sameIdentity(openedIdentity, identityOf(pathInfo)) ||
              (this.#identity && !sameIdentity(this.#identity, openedIdentity))) {
            fail("STORE_FILE_IDENTITY_CHANGED");
          }
          if (before.size > BigInt(this.#limits.maxJournalBytes) ||
              before.size > BigInt(Number.MAX_SAFE_INTEGER)) fail("STORE_JOURNAL_SIZE_LIMIT");
          const priorBytes = await readDescriptor(file, Number(before.size));
          const afterRead = await file.stat({ bigint: true });
          if (!sameVersion(before, afterRead) || !priorBytes.equals(journalRaw)) {
            fail("STORE_JOURNAL_CHANGED");
          }
          // Bind later retries to this newly created empty journal even if the append fails.
          this.#identity = openedIdentity;
          // O_APPEND binds writes to EOF. Torn writes are never silently repaired.
          await file.writeFile(appendText, "utf8");
          await file.sync();
          const afterWrite = await file.stat({ bigint: true });
          if (!afterWrite.isFile() || afterWrite.size > BigInt(this.#limits.maxJournalBytes)) {
            fail("STORE_APPEND_READBACK_MISMATCH");
          }
          let finalPathInfo;
          try { finalPathInfo = await lstat(this.#path); }
          catch { fail("STORE_FILE_IDENTITY_CHANGED"); }
          if (finalPathInfo.isSymbolicLink() || !finalPathInfo.isFile() ||
              !sameIdentity(openedIdentity, identityOf(finalPathInfo))) {
            fail("STORE_FILE_IDENTITY_CHANGED");
          }
          const actualBytes = await readDescriptor(file, Number(afterWrite.size));
          const expectedBytes = Buffer.concat([journalRaw, Buffer.from(appendText, "utf8")]);
          const finalStat = await file.stat({ bigint: true });
          if (!sameVersion(afterWrite, finalStat) || !actualBytes.equals(expectedBytes)) {
            fail("STORE_APPEND_READBACK_MISMATCH");
          }
        } finally { await file.close(); }
        this.#sequence = next;
        this.#head = entry.hash;
        this.#ids.add(idempotencyKey);
        return Object.freeze({ ok: true, duplicate: false, sequence: next, hash: entry.hash });
      } finally {
        await releaseOwnedLock(lockPath, lock, lockOwnerToken);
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
