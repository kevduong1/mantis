/**
 * Compare two bench suite result files (A = baseline, B = candidate):
 *
 *   npx tsx bench/compare.ts baseline.jsonl candidate.jsonl
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { formatComparison, parseResults, summarize } from './lib.js';

async function main(): Promise<void> {
  const [fileA, fileB] = process.argv.slice(2);
  if (!fileA || !fileB) {
    console.error('usage: tsx bench/compare.ts <baseline.jsonl> <candidate.jsonl>');
    process.exit(2);
  }
  const a = parseResults(await fs.readFile(fileA, 'utf8'));
  const b = parseResults(await fs.readFile(fileB, 'utf8'));
  if (a.length === 0 || b.length === 0) {
    console.error(`no run records found (${fileA}: ${a.length}, ${fileB}: ${b.length})`);
    process.exit(2);
  }
  const labelA = a[0]?.label && a[0].label !== 'default' ? a[0].label : path.basename(fileA);
  const labelB = b[0]?.label && b[0].label !== 'default' ? b[0].label : path.basename(fileB);
  console.log(formatComparison(summarize(a), summarize(b), labelA, labelB));
}

main().catch((err) => {
  console.error(err instanceof Error ? (err.stack ?? err.message) : String(err));
  process.exit(1);
});
