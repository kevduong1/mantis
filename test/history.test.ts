import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { HistoryStore } from '../src/app/history.js';

let tmp: string;
beforeEach(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'mantis-hist-'));
});
afterEach(async () => {
  await fs.rm(tmp, { recursive: true, force: true });
});

describe('HistoryStore', () => {
  it('round-trips entries and dedupes consecutive repeats', () => {
    const file = path.join(tmp, 'history.jsonl');
    const store = new HistoryStore(file);
    store.push('hello');
    store.push('hello');
    store.push('world');
    expect(store.list()).toEqual(['hello', 'world']);
  });

  it('never records pasted api keys from /models', () => {
    const store = new HistoryStore(path.join(tmp, 'history.jsonl'));
    store.push('/models anthropic sk-ant-very-secret');
    expect(store.list()).toEqual(['/models anthropic']);
  });
});
