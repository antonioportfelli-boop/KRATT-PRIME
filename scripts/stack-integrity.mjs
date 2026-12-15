import { runStackGuard } from "../packages/kratt-core/src/stack-integrity.mjs";
try {
  if (process.argv.length !== 3) throw new Error("Usage: node scripts/stack-integrity.mjs <manifest.json>");
  const report = runStackGuard(process.argv[2]);
  console.log(JSON.stringify(report, null, 2));
  if (report.structuralStatus !== "CLEAN") process.exitCode = 1;
} catch (error) {
  console.error(JSON.stringify({schema:"3xt-stack-integrity/1",structuralStatus:"BLOCKED",reason:error.message.split("\n")[0],mergeAuthorized:false}));
  process.exitCode = 2;
}
