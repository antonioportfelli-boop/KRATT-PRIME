import test from "node:test";
import assert from "node:assert/strict";
import { collectLinuxDiagnostics, LINUX_DIAGNOSTIC_COMMANDS } from "../src/linux-operations.mjs";

test("one failed command-availability probe is isolated to its diagnostic row", () => {
  let probes = 0;
  const report = collectLinuxDiagnostics({
    platform: "linux",
    commandAvailable: () => {
      probes += 1;
      if (probes === 1) throw new Error("PATH lookup unavailable");
      return true;
    },
    runner: () => ({ status: 0, stdout: "ok", stderr: "", error: null }),
    readFileSync: () => "",
    existsSync: () => false,
    readdirSync: () => [],
  });
  assert.equal(report.state, "COLLECTED_READ_ONLY");
  assert.equal(report.commands.length, LINUX_DIAGNOSTIC_COMMANDS.length);
  assert.equal(report.commands[0].state, "ERROR");
  assert.match(report.commands[0].stderr, /PATH lookup unavailable/);
  assert.equal(report.commands[1].state, "OK");
});

test("an exception from one runner call does not abort remaining read-only diagnostics", () => {
  let calls = 0;
  const report = collectLinuxDiagnostics({
    platform: "linux",
    commandAvailable: () => true,
    runner: () => {
      calls += 1;
      if (calls === 1) throw new Error("simulated spawn failure");
      return { status: 0, stdout: "ok", stderr: "", error: null };
    },
    readFileSync: () => "",
    existsSync: () => { throw new Error("filesystem probe failed"); },
    readdirSync: () => { throw new Error("directory probe failed"); },
  });
  assert.equal(report.state, "COLLECTED_READ_ONLY");
  assert.equal(report.commands.length, LINUX_DIAGNOSTIC_COMMANDS.length);
  assert.equal(report.commands[0].state, "ERROR");
  assert.equal(report.commands[1].state, "OK");
  assert.equal(report.networkManagerConfig.mainConfigPresent, false);
  assert.equal(report.networkManagerConfig.dropInDirectoryPresent, false);
});
