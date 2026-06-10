import fs from 'node:fs/promises';
import path from 'node:path';
import type { SessionSummary } from '../engine/events.js';
import { sessionsDir } from './paths.js';
import { parseEntries } from './store.js';

const HEAD_BYTES = 8192;
const TAIL_BYTES = 4096;

/**
 * Enumerates sessions for the picker without reading whole transcripts:
 * head bytes give meta + first user message, tail bytes give title/recency.
 * Subagent sessions (meta.parent) are hidden.
 */
export async function listSessions(cwd: string): Promise<SessionSummary[]> {
  const dir = sessionsDir(cwd);
  let files: string[];
  try {
    files = (await fs.readdir(dir)).filter((f) => f.endsWith('.jsonl'));
  } catch {
    return [];
  }

  const summaries: SessionSummary[] = [];
  for (const file of files) {
    const full = path.join(dir, file);
    try {
      const summary = await peekSession(full);
      if (summary) summaries.push(summary);
    } catch {
      // unreadable file — skip
    }
  }
  summaries.sort((a, b) => (a.modifiedAt < b.modifiedAt ? 1 : -1));
  return summaries;
}

async function peekSession(filePath: string): Promise<SessionSummary | null> {
  const st = await fs.stat(filePath);
  const handle = await fs.open(filePath, 'r');
  try {
    const headBuf = Buffer.alloc(Math.min(HEAD_BYTES, st.size));
    await handle.read(headBuf, 0, headBuf.length, 0);
    // Drop the last (possibly partial) line of the head window.
    const headText = headBuf.toString('utf8');
    const head = parseEntries(headText.slice(0, headText.lastIndexOf('\n') + 1));

    const meta = head.entries.find((e) => e.t === 'meta');
    if (!meta || meta.t !== 'meta') return null;
    if (meta.parent) return null; // subagent child session

    let preview: string | undefined;
    for (const e of head.entries) {
      if (e.t === 'msg' && e.m.role === 'user' && !e.m.meta?.synthetic) {
        preview = e.m.content.slice(0, 120).replace(/\s+/g, ' ').trim();
        break;
      }
    }

    let title: string | undefined;
    if (st.size > headBuf.length) {
      const tailStart = Math.max(0, st.size - TAIL_BYTES);
      const tailBuf = Buffer.alloc(st.size - tailStart);
      await handle.read(tailBuf, 0, tailBuf.length, tailStart);
      const tailText = tailBuf.toString('utf8');
      const tail = parseEntries(tailText.slice(tailText.indexOf('\n') + 1));
      for (const e of tail.entries) {
        if (e.t === 'title') title = e.title;
      }
    }
    if (!title) {
      for (const e of head.entries) {
        if (e.t === 'title') title = e.title;
      }
    }

    return {
      id: meta.id,
      path: filePath,
      createdAt: meta.createdAt,
      modifiedAt: st.mtime.toISOString(),
      title,
      model: meta.model,
      preview,
    };
  } finally {
    await handle.close();
  }
}
