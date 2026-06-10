import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { rebuildSession } from '../src/session/resume.js';
import { SessionStore, parseEntries } from '../src/session/store.js';
import { newSessionId, projectDir, sanitizeCwd, sessionPath } from '../src/session/paths.js';
import { listSessions } from '../src/session/list.js';
import type { SessionEntry } from '../src/session/entries.js';

let tmp: string;

beforeEach(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'mantis-test-'));
  process.env.MANTIS_HOME = path.join(tmp, '.mantis');
});

afterEach(async () => {
  delete process.env.MANTIS_HOME;
  await fs.rm(tmp, { recursive: true, force: true });
});

describe('paths', () => {
  it('sanitizes cwd like the claude scheme', () => {
    expect(sanitizeCwd('/Users/kevin/repos/mantis')).toBe('-Users-kevin-repos-mantis');
  });
  it('session ids sort chronologically and are filesystem-safe', () => {
    const id = newSessionId(new Date('2026-06-10T14:30:22Z'));
    expect(id).toMatch(/^2026-06-10T14-30-22-[0-9a-z]{6}$/);
  });
});

describe('SessionStore', () => {
  it('appends and reads back entries in order', async () => {
    const file = sessionPath(tmp, 'sess-1');
    const store = new SessionStore(file);
    const entries: SessionEntry[] = [
      { t: 'meta', v: 1, id: 'sess-1', cwd: tmp, model: 'ollama/x', createdAt: '2026-06-10T00:00:00Z' },
      { t: 'msg', id: 'm1', ts: 1, m: { role: 'user', content: 'hello' } },
      { t: 'msg', id: 'm2', ts: 2, m: { role: 'assistant', content: 'hi', stopReason: 'stop' } },
      { t: 'todos', ts: 3, todos: [{ content: 'task', status: 'pending' }] },
    ];
    // fire them concurrently to exercise the serialization queue
    await Promise.all(entries.map((e) => store.append(e)));
    await store.flush();

    const { entries: read, warnings } = await SessionStore.read(file);
    expect(warnings).toEqual([]);
    expect(read).toEqual(entries);
  });

  it('tolerates a truncated trailing line', async () => {
    const file = sessionPath(tmp, 'sess-2');
    const store = new SessionStore(file);
    await store.append({ t: 'msg', id: 'm1', ts: 1, m: { role: 'user', content: 'hello' } });
    await store.flush();
    await fs.appendFile(file, '{"t":"msg","id":"m2"'); // interrupted write

    const { entries, warnings } = await SessionStore.read(file);
    expect(entries).toHaveLength(1);
    expect(warnings.length).toBe(1);
    expect(warnings[0]).toMatch(/truncated final line/);
  });

  it('skips unrecognized entries with a warning', () => {
    const { entries, warnings } = parseEntries(
      '{"t":"msg","id":"m1","ts":1,"m":{"role":"user","content":"a"}}\n{"t":"mystery"}\n',
    );
    expect(entries).toHaveLength(1);
    expect(warnings).toHaveLength(1);
  });
});

describe('rebuildSession', () => {
  it('rebuilds messages, todos, mode and seq', () => {
    const rebuilt = rebuildSession([
      { t: 'meta', v: 1, id: 's', cwd: '/x', model: 'ollama/a', createdAt: 'now' },
      { t: 'msg', id: 'm1', ts: 1, m: { role: 'user', content: 'q' } },
      { t: 'msg', id: 'm2', ts: 2, m: { role: 'assistant', content: 'a', usage: { promptTokens: 9 } } },
      { t: 'todos', ts: 3, todos: [{ content: 'x', status: 'in_progress' }] },
      { t: 'mode', ts: 4, mode: 'auto' },
      { t: 'model', ts: 5, model: 'ollama/b' },
    ]);
    expect(rebuilt.messages).toHaveLength(2);
    expect(rebuilt.todos).toHaveLength(1);
    expect(rebuilt.mode).toBe('auto');
    expect(rebuilt.model).toBe('ollama/b');
    expect(rebuilt.nextMsgSeq).toBe(3);
    expect(rebuilt.lastUsage?.promptTokens).toBe(9);
  });

  it('starts live context at the last compaction summary', () => {
    const rebuilt = rebuildSession([
      { t: 'msg', id: 'm1', ts: 1, m: { role: 'user', content: 'old stuff' } },
      { t: 'msg', id: 'm2', ts: 2, m: { role: 'assistant', content: 'old reply' } },
      { t: 'msg', id: 'm3', ts: 3, m: { role: 'user', content: 'SUMMARY', meta: { compactSummary: true } } },
      { t: 'compact', ts: 4, kind: 'auto', summaryMsgId: 'm3', keep: [] },
      { t: 'msg', id: 'm4', ts: 5, m: { role: 'user', content: 'new question' } },
    ]);
    expect(rebuilt.allMessages).toHaveLength(4);
    expect(rebuilt.messages.map((m) => m.content)).toEqual(['SUMMARY', 'new question']);
  });

  it('synthesizes results for dangling tool calls', () => {
    const rebuilt = rebuildSession([
      {
        t: 'msg',
        id: 'm1',
        ts: 1,
        m: {
          role: 'assistant',
          content: '',
          toolCalls: [{ id: 'c1', name: 'read', args: { path: 'x' }, rawArgs: '{"path":"x"}' }],
        },
      },
    ]);
    expect(rebuilt.messages).toHaveLength(2);
    const result = rebuilt.messages[1];
    expect(result?.role).toBe('toolResult');
    if (result?.role === 'toolResult') {
      expect(result.toolCallId).toBe('c1');
      expect(result.isError).toBe(true);
    }
  });
});

describe('listSessions', () => {
  it('lists newest-first with preview, hiding subagent sessions', async () => {
    const mkSession = async (id: string, opts: { parent?: boolean; user?: string } = {}) => {
      const store = new SessionStore(sessionPath(tmp, id));
      await store.append({
        t: 'meta',
        v: 1,
        id,
        cwd: tmp,
        model: 'ollama/x',
        createdAt: new Date().toISOString(),
        ...(opts.parent ? { parent: { sessionId: 'parent-1', toolCallId: 'c1' } } : {}),
      });
      if (opts.user) {
        await store.append({ t: 'msg', id: 'm1', ts: 1, m: { role: 'user', content: opts.user } });
      }
      await store.flush();
    };

    await mkSession('2026-06-09T00-00-00-aaaaaa', { user: 'first session prompt' });
    await mkSession('2026-06-10T00-00-00-bbbbbb', { user: 'second session prompt' });
    await mkSession('2026-06-10T01-00-00-cccccc', { parent: true });

    const sessions = await listSessions(tmp);
    expect(sessions).toHaveLength(2);
    expect(sessions.every((s) => !s.id.includes('cccccc'))).toBe(true);
    expect(sessions.map((s) => s.preview)).toContain('first session prompt');
    expect(await fs.readdir(path.join(projectDir(tmp), 'sessions'))).toHaveLength(3);
  });
});
