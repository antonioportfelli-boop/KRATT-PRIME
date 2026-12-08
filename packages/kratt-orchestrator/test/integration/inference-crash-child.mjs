import { build, poolFor } from "./inference-fixture.mjs";
const [schema, where] = process.argv.slice(2);
const pool = poolFor(schema);
const host = build(pool, {}, async (_url, init) => {
  if (where === "after-send") {
    // Independent commit is the observable provider side effect in this fixture.
    await pool.query("INSERT INTO provider_calls VALUES($1)", [init.headers["X-Client-Request-Id"]]);
  }
  process.kill(process.pid, "SIGKILL");
});
await host.worker().runOnce();
throw new Error("CRASH_POINT_NOT_REACHED");
