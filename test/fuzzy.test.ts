import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FileTracker } from '../src/engine/file-tracker.js';
import { DefaultDiscovery } from '../src/tools/discovery/index.js';
import { FuzzyIndex, levenshtein, scorePath } from '../src/tools/discovery/fuzzy.js';
import { editTool } from '../src/tools/edit.js';
import { readTool } from '../src/tools/read.js';
import type { ToolContext } from '../src/tools/types.js';

const signal = new AbortController().signal;

describe('levenshtein', () => {
  it('computes edit distances', () => {
    expect(levenshtein('', '')).toBe(0);
    expect(levenshtein('abc', 'abc')).toBe(0);
    expect(levenshtein('abc', '')).toBe(3);
    expect(levenshtein('truncat', 'truncate')).toBe(1);
    expect(levenshtein('kitten', 'sitting')).toBe(3);
  });
});

describe('scorePath', () => {
  it('ranks exact basename matches highest', () => {
    expect(scorePath('truncate.ts', 'src/tools/truncate.ts')).toBeGreaterThan(0.9);
  });

  it('clears the floor for a misspelled basename', () => {
    expect(scorePath('src/tols/truncat.ts', 'src/tools/truncate.ts')).toBeGreaterThanOrEqual(0.65);
  });

  it('rejects unrelated files', () => {
    expect(scorePath('banana.md', 'src/tools/truncate.ts')).toBeLessThan(0.65);
  });

  it('rewards shared directory segments', () => {
    const right = scorePath('src/tools/red.ts', 'src/tools/read.ts');
    const wrong = scorePath('src/tools/red.ts', 'lib/other/read.ts');
    expect(right).toBeGreaterThan(wrong);
  });

  it('falls back to subsequence matching for mangled names', () => {
    expect(scorePath('utilmoney', 'src/util/money.js')).toBeGreaterThanOrEqual(0.65);
  });
});

describe('FuzzyIndex + tool error recovery', () => {
  let tmp: string;

  beforeEach(async () => {
    tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'mantis-fuzzy-'));
    await fs.mkdir(path.join(tmp, 'src', 'tools'), { recursive: true });
    await fs.writeFile(path.join(tmp, 'src', 'tools', 'truncate.ts'), 'export const X = 1;\n');
    await fs.writeFile(path.join(tmp, 'src', 'tools', 'read.ts'), 'export const Y = 2;\n');
    await fs.writeFile(path.join(tmp, 'README.md'), '# hi\n');
  });

  afterEach(async () => {
    await fs.rm(tmp, { recursive: true, force: true });
  });

  function ctx(): ToolContext {
    return {
      cwd: tmp,
      limits: { maxToolResultTokens: 4000, readLines: 1000 },
      fileTracker: new FileTracker(),
      discovery: new DefaultDiscovery(tmp),
      saveArtifact: async () => '/tmp/artifact.txt',
    };
  }

  it('suggests the right file for a misspelled path', async () => {
    const index = new FuzzyIndex(tmp);
    const suggestions = await index.suggest('src/tols/truncate.ts', signal);
    expect(suggestions[0]).toBe('src/tools/truncate.ts');
  });

  it('returns nothing when no candidate clears the floor', async () => {
    const index = new FuzzyIndex(tmp);
    expect(await index.suggest('zzz.xyz', signal)).toEqual([]);
  });

  it('read error includes a did-you-mean suggestion', async () => {
    const out = await readTool.run(ctx(), { path: 'src/tols/truncate.ts' }, signal);
    expect(out.isError).toBe(true);
    expect(out.content).toContain('File not found');
    expect(out.content).toContain('Did you mean: src/tools/truncate.ts');
  });

  it('read error falls back to generic hint with no match', async () => {
    const out = await readTool.run(ctx(), { path: 'zzz.xyz' }, signal);
    expect(out.isError).toBe(true);
    expect(out.content).toContain('try glob or grep');
  });

  it('edit error includes a did-you-mean suggestion', async () => {
    const out = await editTool.run(ctx(), { path: 'src/tools/truncat.ts', old_string: 'a', new_string: 'b' }, signal);
    expect(out.isError).toBe(true);
    expect(out.content).toContain('Did you mean: src/tools/truncate.ts');
  });

  it('DefaultDiscovery without a cwd disables fuzzy', async () => {
    const discovery = new DefaultDiscovery();
    expect(await discovery.fuzzy('anything', signal)).toEqual([]);
  });
});
