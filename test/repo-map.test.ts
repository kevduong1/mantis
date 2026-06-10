import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DefaultDiscovery } from '../src/tools/discovery/index.js';
import { buildRepoMap, symbolName } from '../src/tools/discovery/repo-map.js';
import { repoMapBudget, contextPackBudget } from '../src/tools/truncate.js';
import { estimateTokens } from '../src/util/tokens.js';

const signal = new AbortController().signal;

describe('symbolName', () => {
  it('extracts names from declaration lines', () => {
    expect(symbolName('export function alpha(x: number): number {')).toBe('alpha');
    expect(symbolName('export class Widget {')).toBe('Widget');
    expect(symbolName('export const MAX = 500;')).toBe('MAX');
    expect(symbolName('def main():')).toBe('main');
    expect(symbolName('pub fn new() -> Self {')).toBe('new');
    expect(symbolName('render(force: boolean): string {')).toBe('render');
    expect(symbolName('## Install steps')).toBe('"Install steps"');
    expect(symbolName('???')).toBeNull();
  });
});

describe('repoMapBudget / contextPackBudget', () => {
  it('scales with usable context within clamps', () => {
    expect(repoMapBudget(6000)).toBe(150);
    expect(repoMapBudget(26_000)).toBe(520);
    expect(repoMapBudget(500_000)).toBe(1500);
    expect(contextPackBudget(6000)).toBe(400);
    expect(contextPackBudget(120_000)).toBe(1800);
  });
});

describe('buildRepoMap', () => {
  let tmp: string;

  beforeEach(async () => {
    tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'mantis-map-'));
    await fs.mkdir(path.join(tmp, 'src', 'engine'), { recursive: true });
    await fs.mkdir(path.join(tmp, 'test'), { recursive: true });
    await fs.writeFile(
      path.join(tmp, 'src', 'engine', 'loop.ts'),
      'export function runTurn() {\n  return 1;\n}\n\nexport class TurnRuntime {\n}\n',
    );
    await fs.writeFile(path.join(tmp, 'src', 'util.ts'), 'export const helper = 1;\nexport function fmt() {\n}\n');
    await fs.writeFile(path.join(tmp, 'test', 'loop.test.ts'), 'describe("x", () => {});\n');
    await fs.writeFile(path.join(tmp, 'README.md'), '# mantis\n\n## Usage\n');
  });

  afterEach(async () => {
    await fs.rm(tmp, { recursive: true, force: true });
  });

  it('renders a tree plus key symbols within budget', async () => {
    const map = await buildRepoMap({ cwd: tmp, discovery: new DefaultDiscovery(tmp), budgetTokens: 600, signal });
    expect(map).not.toBeNull();
    expect(map!.tokens).toBeLessThanOrEqual(600);
    expect(estimateTokens(map!.text)).toBe(map!.tokens);
    expect(map!.fileCount).toBe(4);
    expect(map!.text).toContain('src/engine/: loop.ts');
    expect(map!.text).toContain('key symbols:');
    expect(map!.text).toContain('src/engine/loop.ts: runTurn TurnRuntime');
    expect(map!.text).toContain('[repo map —');
  });

  it('drops the symbol section at a tiny budget', async () => {
    const map = await buildRepoMap({ cwd: tmp, discovery: new DefaultDiscovery(tmp), budgetTokens: 80, signal });
    expect(map).not.toBeNull();
    expect(map!.tokens).toBeLessThanOrEqual(90); // trailer overhead tolerance
    expect(map!.text).not.toContain('key symbols:');
  });

  it('ranks src files above tests for symbol outlining', async () => {
    const map = await buildRepoMap({ cwd: tmp, discovery: new DefaultDiscovery(tmp), budgetTokens: 1500, signal });
    const text = map!.text;
    const srcIdx = text.indexOf('src/engine/loop.ts:');
    const testIdx = text.indexOf('test/loop.test.ts:');
    expect(srcIdx).toBeGreaterThan(-1);
    if (testIdx !== -1) expect(srcIdx).toBeLessThan(testIdx);
  });

  it('returns null for an empty directory', async () => {
    const empty = await fs.mkdtemp(path.join(os.tmpdir(), 'mantis-map-empty-'));
    const map = await buildRepoMap({ cwd: empty, discovery: new DefaultDiscovery(empty), budgetTokens: 500, signal });
    expect(map).toBeNull();
    await fs.rm(empty, { recursive: true, force: true });
  });
});
