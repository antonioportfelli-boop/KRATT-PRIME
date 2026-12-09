#!/usr/bin/env node
import { readFile } from 'node:fs/promises';
import { verifySourceInventory, createGitHubEvidenceReader } from '../packages/kratt-orchestrator/src/source-inventory-verifier.mjs';

// No network access unless the operator explicitly requests live verification.
const args = process.argv.slice(2);
if (args.length !== 1 || args[0] !== '--live') {
  console.error('Usage: node scripts/verify-source-inventory.mjs --live');
  process.exitCode = 2;
} else {
  try {
    const inventory = JSON.parse(await readFile(new URL('../reports/source-of-truth-inventory.json', import.meta.url), 'utf8'));
    const reader = createGitHubEvidenceReader({ token: process.env.GITHUB_TOKEN || undefined });
    const receipt = await verifySourceInventory(inventory, reader);
    console.log(JSON.stringify(receipt, null, 2));
    process.exitCode = receipt.verdict === 'VERIFIED_PINNED_SNAPSHOT' ? 0 : 1;
  } catch {
    console.error(JSON.stringify({ verdict: 'DENY', failures: ['EVIDENCE_INITIALIZATION_FAILED'], release_authorized: false }));
    process.exitCode = 1;
  }
}
