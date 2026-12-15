import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, mkdtempSync, openSync, readSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const sha = /^[a-f0-9]{40}$/u;
const id = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,95}$/u;
const MAX = 32;

export function orderStack(lanes) {
  if (!Array.isArray(lanes) || !lanes.length || lanes.length > MAX) throw new Error("invalid lane count");
  const entries = new Map();
  for (const lane of lanes) {
    if (!lane || typeof lane.id !== "string" || !id.test(lane.id) || entries.has(lane.id) ||
        typeof lane.head !== "string" || !sha.test(lane.head) ||
        typeof lane.expectedMergeBase !== "string" || !sha.test(lane.expectedMergeBase) ||
        !Array.isArray(lane.after) || lane.after.length >= MAX ||
        lane.after.some(x => typeof x !== "string" || !id.test(x)) ||
        new Set(lane.after).size !== lane.after.length) throw new Error("invalid or duplicate lane");
    entries.set(lane.id, lane);
  }
  const active = new Set(), finished = new Set(), ordered = [];
  function visit(name) {
    if (!entries.has(name)) throw new Error("unknown dependency: " + name);
    if (active.has(name)) throw new Error("dependency cycle: " + name);
    if (finished.has(name)) return;
    active.add(name);
    const lane = entries.get(name);
    for (const dependency of [...lane.after].sort()) visit(dependency);
    active.delete(name);
    finished.add(name);
    ordered.push(lane);
  }
  for (const name of [...entries.keys()].sort()) visit(name);
  return ordered;
}

export function migrationCollisions(paths) {
  const ids = new Map();
  for (const path of paths) {
    const match = /(?:^|\/)migrations\/(\d+)[_-][^/]+\.sql$/u.exec(path);
    if (!match) continue;
    // Separate migration directories have independent namespaces.
    const key = path.slice(0, path.lastIndexOf("/") + 1) + BigInt(match[1]).toString();
    if (!ids.has(key)) ids.set(key, []);
    ids.get(key).push(path);
  }
  return [...ids.values()].filter(group => group.length > 1);
}

function git(cwd, args, env = process.env, input) {
  return execFileSync("git", ["-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false", ...args], {
    cwd, env, input, encoding: "utf8", timeout: 20_000, maxBuffer: 4 * 1024 * 1024,
    stdio: ["pipe", "pipe", "pipe"],
  }).trimEnd();
}

export function inspectStack({base, lanes}, cwd = process.cwd()) {
  if (typeof base !== "string" || !sha.test(base)) throw new Error("invalid baseline SHA");
  const ordered = orderStack(lanes);
  const objectPath = git(cwd, ["rev-parse", "--path-format=absolute", "--git-path", "objects"]);
  if (objectPath.includes("\n") || objectPath.includes(":")) throw new Error("unsupported Git object directory");
  const dir = mkdtempSync(join(tmpdir(), "kratt-stack-"));
  const env = {PATH:process.env.PATH, SYSTEMROOT:process.env.SYSTEMROOT,
    GIT_CONFIG_NOSYSTEM:"1", GIT_CONFIG_GLOBAL:process.platform === "win32" ? "NUL" : "/dev/null",
    GIT_ALTERNATE_OBJECT_DIRECTORIES: objectPath, GIT_NO_REPLACE_OBJECTS: "1",
    GIT_AUTHOR_NAME: "Stack integrity simulation", GIT_AUTHOR_EMAIL: "stack-guard@example.invalid",
    GIT_COMMITTER_NAME: "Stack integrity simulation", GIT_COMMITTER_EMAIL: "stack-guard@example.invalid",
    GIT_AUTHOR_DATE:"2000-01-01T00:00:00Z", GIT_COMMITTER_DATE:"2000-01-01T00:00:00Z"};
  const run = (args, input) => git(dir, args, env, input);
  try {
    run(["init", "--bare", "--quiet"]);
    if (run(["rev-parse", base + "^{commit}"]) !== base) throw new Error("baseline is not a commit");
    // A stale checkout cannot certify current merge readiness. The caller pins a verified remote head.
    let parent = base;
    const blocked = new Set(), patches = new Map(), results = [];
    for (const lane of ordered) {
      const head = run(["rev-parse", lane.head + "^{commit}"]);
      if (head !== lane.head) throw new Error("lane head is not a commit: " + lane.id);
      const observed = run(["merge-base", "--all", base, head]).split("\n");
      const result = {id:lane.id, head, expectedMergeBase:lane.expectedMergeBase, observedMergeBases:observed,
        after:[...lane.after].sort(), duplicatePatchOf:null, state:"NOT_RUN"};
      results.push(result);
      if (lane.after.some(x => blocked.has(x))) {
        result.state = "DEPENDENCY_BLOCKED";
      } else if (observed.length !== 1 || observed[0] !== lane.expectedMergeBase) {
        result.state = "MERGE_BASE_DRIFT";
      } else {
        const diff = run(["diff", "--no-ext-diff", "--no-textconv", "--binary", observed[0], head]);
        if (diff) {
          const patchId = run(["patch-id", "--stable"], diff + "\n").split(" ")[0];
          if (patchId) {
            result.duplicatePatchOf = patches.get(patchId) ?? null;
            if (!patches.has(patchId)) patches.set(patchId, lane.id);
          }
        }
        try {
          run(["merge-base", "--is-ancestor", head, parent]);
          result.state = "ALREADY_IN_CANDIDATE_ANCESTRY";
        } catch (error) {
          if (error.status !== 1) throw error;
          try {
            const tree = run(["-c", "merge.renames=true", "merge-tree", "--write-tree", parent, head]);
            if (!sha.test(tree)) throw new Error("unexpected merge-tree output");
            parent = run(["commit-tree", tree, "-p", parent, "-p", head, "-m", "Stack integrity simulation"]);
            result.state = "MERGE_TREE_CLEAN";
            result.tree = tree;
          } catch (error) {
            if (error.status !== 1) throw error;
            result.state = "MERGE_CONFLICT";
            // Do not echo arbitrary contents or diagnostics from the candidate.
          }
        }
      }
      if (["MERGE_CONFLICT", "MERGE_BASE_DRIFT", "DEPENDENCY_BLOCKED"].includes(result.state)) blocked.add(lane.id);
    }
    const candidateTree = run(["rev-parse", parent + "^{tree}"]);
    const collisions = migrationCollisions(run(["ls-tree", "-rz", "--name-only", candidateTree]).split("\0"));
    const report = {schema:"3xt-stack-integrity/1", base, candidateCommit:parent, candidateTree,
      scope:blocked.size ? "PARTIAL_SIMULATION" : "COMPLETE_SIMULATION",
      structuralStatus:blocked.size || collisions.length ? "BLOCKED" : "CLEAN",
      migrationCollisions:collisions, lanes:results,
      releaseReadiness:"UNVERIFIED", exactHeadCI:"NOT_RUN", independentReview:"UNVERIFIED",
      externalAuthority:"NOT_CONNECTED", mergeAuthorized:false};
    const reportDigest = "sha256:" + createHash("sha256").update(JSON.stringify(report)).digest("hex");
    return {...report, reportDigest};
  } finally {
    rmSync(dir, {recursive:true, force:true});
  }
}

export function runStackGuard(path, cwd = process.cwd()) {
  const data = Buffer.alloc(64 * 1024 + 1);
  const fd = openSync(path, "r");
  let length = 0;
  try {
    while (length < data.length) {
      const n = readSync(fd, data, length, data.length - length, null);
      if (!n) break;
      length += n;
    }
  } finally { closeSync(fd); }
  if (length === data.length) throw new Error("stack manifest exceeds 64 KiB");
  return inspectStack(JSON.parse(data.toString("utf8", 0, length)), cwd);
}
