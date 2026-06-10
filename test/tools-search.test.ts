import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FileTracker } from '../src/engine/file-tracker.js';
import { DefaultDiscovery } from '../src/tools/discovery/index.js';
import { globTool } from '../src/tools/glob.js';
import { grepTool } from '../src/tools/grep.js';
import { todoTool } from '../src/tools/todo.js';
import type { ToolContext } from '../src/tools/types.js';
import type { TodoItem } from '../src/engine/messages.js';

let tmp: string;

beforeEach(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'mantis-search-'));
  await fs.mkdir(path.join(tmp, 'src', 'deep'), { recursive: true });
  await fs.mkdir(path.join(tmp, 'node_modules', 'junk'), { recursive: true });
  await fs.writeFile(path.join(tmp, 'src', 'app.ts'), 'export function main() {\n  // TODO: implement\n}\n');
  await fs.writeFile(path.join(tmp, 'src', 'deep', 'util.ts'), 'export const TODO_LIST = [];\nconst x = 1;\n');
  await fs.writeFile(path.join(tmp, 'README.md'), '# readme\nnothing here\n');
  await fs.writeFile(path.join(tmp, 'node_modules', 'junk', 'index.ts'), 'TODO ignored\n');
});

afterEach(async () => {
  await fs.rm(tmp, { recursive: true, force: true });
});

function ctx(): ToolContext {
  return {
    cwd: tmp,
    limits: { maxToolResultTokens: 4000, readLines: 1000 },
    fileTracker: new FileTracker(),
    discovery: new DefaultDiscovery(),
    saveArtifact: async () => '/tmp/artifact.txt',
    setTodos: () => {},
  };
}

const signal = new AbortController().signal;

describe('grep tool', () => {
  it('finds content matches with line numbers', async () => {
    const out = await grepTool.run(ctx(), { pattern: 'TODO' }, signal);
    expect(out.isError).toBeFalsy();
    expect(out.content).toContain('app.ts');
    expect(out.content).toContain('2:');
    expect(out.content).toContain('util.ts');
  });

  it('reports zero matches cleanly', async () => {
    const out = await grepTool.run(ctx(), { pattern: 'zebra_unicorn' }, signal);
    expect(out.content).toContain('No matches');
  });

  it('files mode lists matching paths only', async () => {
    const out = await grepTool.run(ctx(), { pattern: 'TODO', mode: 'files' }, signal);
    expect(out.content).toContain('app.ts');
    expect(out.content).not.toContain('2:');
  });

  it('respects glob filters', async () => {
    const out = await grepTool.run(ctx(), { pattern: '.', glob: '*.md' }, signal);
    expect(out.content).toContain('README.md');
    expect(out.content).not.toContain('app.ts');
  });

  it('truncates with an affordance at head_limit', async () => {
    const lines = Array.from({ length: 100 }, (_, i) => `match line ${i}`).join('\n');
    await fs.writeFile(path.join(tmp, 'big.txt'), lines);
    const out = await grepTool.run(ctx(), { pattern: 'match', head_limit: 10 }, signal);
    expect(out.content).toContain('[10 of');
    expect(out.content).toContain('head_limit');
  });

  it('surfaces regex errors with a hint', async () => {
    const out = await grepTool.run(ctx(), { pattern: '(unclosed' }, signal);
    expect(out.isError).toBe(true);
    expect(out.content).toMatch(/Escape special characters|simplify/);
  });
});

describe('glob tool', () => {
  it('matches files and skips node_modules', async () => {
    const out = await globTool.run(ctx(), { pattern: '**/*.ts' }, signal);
    expect(out.content).toContain('src/app.ts');
    expect(out.content).toContain('src/deep/util.ts');
    expect(out.content).not.toContain('node_modules');
  });

  it('reports zero matches', async () => {
    const out = await globTool.run(ctx(), { pattern: '**/*.rs' }, signal);
    expect(out.content).toContain('No files match');
  });
});

describe('todo tool', () => {
  it('replaces the list and reports a summary', async () => {
    let captured: TodoItem[] = [];
    const c = { ...ctx(), setTodos: (todos: TodoItem[]) => void (captured = todos) };
    const out = await todoTool.run(
      c,
      {
        todos: [
          { content: 'read the code', status: 'completed' },
          { content: 'write the fix', status: 'in_progress' },
          { content: 'run tests', status: 'pending' },
        ],
      },
      signal,
    );
    expect(captured).toHaveLength(3);
    expect(out.content).toContain('1/3 done');
    expect(out.content).toContain('write the fix');
  });

  it('demotes extra in_progress items', async () => {
    let captured: TodoItem[] = [];
    const c = { ...ctx(), setTodos: (todos: TodoItem[]) => void (captured = todos) };
    const out = await todoTool.run(
      c,
      {
        todos: [
          { content: 'a', status: 'in_progress' },
          { content: 'b', status: 'in_progress' },
        ],
      },
      signal,
    );
    expect(captured.filter((t) => t.status === 'in_progress')).toHaveLength(1);
    expect(out.content).toContain('demoted');
  });
});
