#!/usr/bin/env node
import { readFile } from 'node:fs/promises';
import { verifySourceInventory, createGitHubEvidenceReader } from '../packages/kratt-orchestrator/src/source-inventory-verifier.mjs';

// No network access unless the operator explicitly requests live verification.
const args = process.argv.slice(2);
const historical = args.length === 1 && args[0] === '--live';
const restoration = args.length === 2 && args[0] === '--live' && args[1] === '--restoration';
if (!historical && !restoration) {
  console.error('Usage: node scripts/verify-source-inventory.mjs --live [--restoration]');
  process.exitCode = 2;
} else {
  try {
    const path = restoration ? '../reports/source-of-truth-inventory-restoration.json' : '../reports/source-of-truth-inventory.json';
    const inventory = JSON.parse(await readFile(new URL(path, import.meta.url), 'utf8'));
    const reader = createGitHubEvidenceReader({ token: process.env.GITHUB_TOKEN || undefined });
    const receipt = await verifySourceInventory(inventory, reader);
    console.log(JSON.stringify(receipt, null, 2));
    process.exitCode = receipt.verdict === 'VERIFIED_PINNED_SNAPSHOT' ? 0 : 1;
  } catch {
    console.error(JSON.stringify({ verdict: 'DENY', failures: ['EVIDENCE_INITIALIZATION_FAILED'], release_authorized: false }));
    process.exitCode = 1;
  }
}
