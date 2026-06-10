import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FileTracker } from '../src/engine/file-tracker.js';
import { DefaultDiscovery } from '../src/tools/discovery/index.js';
import { extractOutline } from '../src/tools/discovery/outline.js';
import { outlineTool } from '../src/tools/outline.js';
import type { ToolContext } from '../src/tools/types.js';

const signal = new AbortController().signal;

const TS_SAMPLE = `import fs from 'node:fs';

export const MAX = 500;

export function alpha(x: number): number {
  return x + 1;
}

export interface Thing {
  id: string;
}

export type Mode = 'a' | 'b';

export class Widget {
  count = 0;

  render(force: boolean): string {
    if (force) {
      return 'x';
    }
    return '';
  }
}

function helper() {
  return 1;
}
`;

describe('extractOutline', () => {
  it('extracts typescript symbols with line numbers and spans', () => {
    const entries = extractOutline(TS_SAMPLE, '.ts')!;
    const texts = entries.map((e) => e.text);
    expect(texts).toContain('export const MAX = 500;');
    expect(texts).toContain('export function alpha(x: number): number {');
    expect(texts).toContain('export interface Thing {');
    expect(texts).toContain("export type Mode = 'a' | 'b';");
    expect(texts).toContain('export class Widget {');
    expect(texts).toContain('render(force: boolean): string {');
    expect(texts).toContain('function helper() {');
    // control flow must not appear as a symbol
    expect(texts.some((t) => t.startsWith('if ('))).toBe(false);
    expect(texts.some((t) => t.startsWith('return'))).toBe(false);

    const alpha = entries.find((e) => e.text.includes('function alpha'))!;
    expect(alpha.line).toBe(5);
    const thing = entries.find((e) => e.text.includes('interface Thing'))!;
    expect(thing.line - alpha.line).toBe(alpha.span);
  });

  it('extracts python defs and classes', () => {
    const py = 'import os\n\nclass Foo:\n    def bar(self):\n        pass\n\nasync def main():\n    pass\n';
    const texts = extractOutline(py, '.py')!.map((e) => e.text);
    expect(texts).toEqual(['class Foo:', 'def bar(self):', 'async def main():']);
  });

  it('extracts go funcs and types', () => {
    const go = 'package main\n\ntype Server struct {\n\tport int\n}\n\nfunc (s *Server) Start() error {\n\treturn nil\n}\n\nfunc main() {\n}\n';
    const texts = extractOutline(go, '.go')!.map((e) => e.text);
    expect(texts).toEqual(['type Server struct {', 'func (s *Server) Start() error {', 'func main() {']);
  });

  it('extracts rust items', () => {
    const rs = 'pub struct Point { x: i32 }\n\nimpl Point {\n    pub fn new() -> Self {\n        todo!()\n    }\n}\n';
    const texts = extractOutline(rs, '.rs')!.map((e) => e.text);
    expect(texts).toEqual(['pub struct Point { x: i32 }', 'impl Point {', 'pub fn new() -> Self {']);
  });

  it('extracts markdown headings', () => {
    const md = '# Title\n\ntext\n\n## Section\n\nmore\n';
    const texts = extractOutline(md, '.md')!.map((e) => e.text);
    expect(texts).toEqual(['# Title', '## Section']);
  });

  it('returns null for unsupported extensions', () => {
    expect(extractOutline('whatever', '.xyz')).toBeNull();
  });
});

describe('outline tool', () => {
  let tmp: string;

  beforeEach(async () => {
    tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'mantis-outline-'));
    await fs.writeFile(path.join(tmp, 'sample.ts'), TS_SAMPLE);
    await fs.writeFile(path.join(tmp, 'data.xyz'), 'binary-ish\n');
    await fs.writeFile(path.join(tmp, 'empty.ts'), '// just a comment\n');
  });

  afterEach(async () => {
    await fs.rm(tmp, { recursive: true, force: true });
  });

  function ctx(overrides: Partial<ToolContext> = {}): ToolContext {
    return {
      cwd: tmp,
      limits: { maxToolResultTokens: 4000, readLines: 1000 },
      fileTracker: new FileTracker(),
      discovery: new DefaultDiscovery(tmp),
      saveArtifact: async () => '/tmp/artifact.txt',
      ...overrides,
    };
  }

  it('outputs numbered signatures with span hints and a trailer', async () => {
    const out = await outlineTool.run(ctx(), { path: 'sample.ts' }, signal);
    expect(out.isError).toBeFalsy();
    expect(out.content).toContain('5:export function alpha(x: number): number {');
    expect(out.content).toMatch(/\[\d+ lines?\]/);
    expect(out.content).toContain('read with offset=<line> limit=<lines>');
    expect(out.content).toContain('symbols');
  });

  it('does not satisfy the read-before-edit gate', async () => {
    const tracker = new FileTracker();
    await outlineTool.run(ctx({ fileTracker: tracker }), { path: 'sample.ts' }, signal);
    expect(await tracker.freshness(path.join(tmp, 'sample.ts'))).toBe('untracked');
  });

  it('errors with a hint on unsupported extensions', async () => {
    const out = await outlineTool.run(ctx(), { path: 'data.xyz' }, signal);
    expect(out.isError).toBe(true);
    expect(out.content).toContain('no outline support for .xyz');
    expect(out.content).toContain('use read');
  });

  it('reports symbol-less files cleanly', async () => {
    const out = await outlineTool.run(ctx(), { path: 'empty.ts' }, signal);
    expect(out.isError).toBeFalsy();
    expect(out.content).toContain('no symbols found');
  });

  it('suggests a close path when the file is missing', async () => {
    const out = await outlineTool.run(ctx(), { path: 'sampel.ts' }, signal);
    expect(out.isError).toBe(true);
    expect(out.content).toContain('Did you mean: sample.ts');
  });

  it('truncates to the token budget with a continuation hint', async () => {
    const big = Array.from({ length: 200 }, (_, i) => `export function fn${i}() {\n  return ${i};\n}\n`).join('\n');
    await fs.writeFile(path.join(tmp, 'big.ts'), big);
    const tight = ctx();
    tight.limits.maxToolResultTokens = 100;
    const out = await outlineTool.run(tight, { path: 'big.ts' }, signal);
    expect(out.meta?.truncated).toBe(true);
    expect(out.content).toMatch(/\[first \d+ of 200 symbols/);
  });
});
