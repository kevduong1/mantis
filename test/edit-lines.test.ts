import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FileTracker } from '../src/engine/file-tracker.js';
import { DefaultDiscovery } from '../src/tools/discovery/index.js';
import { editLinesTool } from '../src/tools/edit-lines.js';
import type { ToolContext } from '../src/tools/types.js';

const signal = new AbortController().signal;

const CONTENT = 'line one\nline two\nline three\nline four\nline five\n';

describe('edit_lines tool', () => {
  let tmp: string;
  let tracker: FileTracker;

  beforeEach(async () => {
    tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'mantis-editlines-'));
    await fs.writeFile(path.join(tmp, 'file.txt'), CONTENT);
    tracker = new FileTracker();
    await tracker.recordRead(path.join(tmp, 'file.txt'));
  });

  afterEach(async () => {
    await fs.rm(tmp, { recursive: true, force: true });
  });

  function ctx(): ToolContext {
    return {
      cwd: tmp,
      limits: { maxToolResultTokens: 4000, readLines: 1000 },
      fileTracker: tracker,
      discovery: new DefaultDiscovery(tmp),
      saveArtifact: async () => '/tmp/artifact.txt',
    };
  }

  it('replaces a line range and echoes a numbered window', async () => {
    const out = await editLinesTool.run(
      ctx(),
      { path: 'file.txt', start_line: 2, end_line: 3, new_text: 'replaced A\nreplaced B\nreplaced C' },
      signal,
    );
    expect(out.isError).toBeFalsy();
    expect(out.content).toContain('replaced 2 lines with 3');
    expect(out.content).toContain('2:replaced A');
    const updated = await fs.readFile(path.join(tmp, 'file.txt'), 'utf8');
    expect(updated).toBe('line one\nreplaced A\nreplaced B\nreplaced C\nline four\nline five\n');
  });

  it('deletes lines when new_text is empty', async () => {
    const out = await editLinesTool.run(ctx(), { path: 'file.txt', start_line: 2, end_line: 4, new_text: '' }, signal);
    expect(out.isError).toBeFalsy();
    const updated = await fs.readFile(path.join(tmp, 'file.txt'), 'utf8');
    expect(updated).toBe('line one\nline five\n');
  });

  it('enforces read-before-edit', async () => {
    const fresh = ctx();
    fresh.fileTracker = new FileTracker();
    const out = await editLinesTool.run(fresh, { path: 'file.txt', start_line: 1, end_line: 1, new_text: 'x' }, signal);
    expect(out.isError).toBe(true);
    expect(out.content).toContain('Read file.txt first');
  });

  it('rejects stale files', async () => {
    await fs.writeFile(path.join(tmp, 'file.txt'), 'changed externally\n');
    const out = await editLinesTool.run(ctx(), { path: 'file.txt', start_line: 1, end_line: 1, new_text: 'x' }, signal);
    expect(out.isError).toBe(true);
    expect(out.content).toContain('changed on disk');
  });

  it('accepts a matching anchor (whitespace-insensitive)', async () => {
    const out = await editLinesTool.run(
      ctx(),
      { path: 'file.txt', start_line: 2, end_line: 2, new_text: 'two!', anchor: '  line   two ' },
      signal,
    );
    expect(out.isError).toBeFalsy();
  });

  it('rejects a mismatched anchor with a re-anchoring window', async () => {
    const out = await editLinesTool.run(
      ctx(),
      { path: 'file.txt', start_line: 2, end_line: 2, new_text: 'x', anchor: 'line three' },
      signal,
    );
    expect(out.isError).toBe(true);
    expect(out.content).toContain('anchor mismatch at file.txt:2');
    expect(out.content).toContain('2:line two');
    expect(out.content).toContain('Re-anchor');
  });

  it('requires an anchor once the file was written this session', async () => {
    const c = ctx();
    await editLinesTool.run(c, { path: 'file.txt', start_line: 1, end_line: 1, new_text: 'first!' }, signal);
    const out = await editLinesTool.run(c, { path: 'file.txt', start_line: 3, end_line: 3, new_text: 'x' }, signal);
    expect(out.isError).toBe(true);
    expect(out.content).toContain('line numbers may have drifted');

    const withAnchor = await editLinesTool.run(
      c,
      { path: 'file.txt', start_line: 3, end_line: 3, new_text: 'three!', anchor: 'line three' },
      signal,
    );
    expect(withAnchor.isError).toBeFalsy();
  });

  it('suggests a close path for misspelled files', async () => {
    const out = await editLinesTool.run(ctx(), { path: 'fil.txt', start_line: 1, end_line: 1, new_text: 'x' }, signal);
    expect(out.isError).toBe(true);
    expect(out.content).toContain('Did you mean: file.txt');
  });

  it('rejects out-of-range and inverted ranges', async () => {
    const past = await editLinesTool.run(ctx(), { path: 'file.txt', start_line: 99, end_line: 99, new_text: 'x' }, signal);
    expect(past.isError).toBe(true);
    expect(past.content).toContain('past the end');
    const inverted = await editLinesTool.run(ctx(), { path: 'file.txt', start_line: 3, end_line: 2, new_text: 'x' }, signal);
    expect(inverted.isError).toBe(true);
  });
});
