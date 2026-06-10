import fs from 'node:fs/promises';
import path from 'node:path';
import { SerialQueue } from '../util/async.js';
import { ensureDir } from '../util/fsx.js';
import { SessionEntrySchema, type SessionEntry } from './entries.js';

const MAX_READ_BYTES = 50 * 1024 * 1024;

/**
 * Append-only JSONL store. Appends are serialized so concurrent writers never
 * interleave lines; the reader tolerates a malformed trailing line (crash
 * mid-append loses at most that line).
 */
export class SessionStore {
  private queue = new SerialQueue();
  private dirReady = false;

  constructor(readonly filePath: string) {}

  append(entry: SessionEntry): Promise<void> {
    return this.queue.run(async () => {
      if (!this.dirReady) {
        await ensureDir(path.dirname(this.filePath));
        this.dirReady = true;
      }
      await fs.appendFile(this.filePath, `${JSON.stringify(entry)}\n`, 'utf8');
    });
  }

  /** Resolves once all queued appends have hit the filesystem. */
  flush(): Promise<void> {
    return this.queue.drain();
  }

  static async read(filePath: string): Promise<{ entries: SessionEntry[]; warnings: string[] }> {
    const st = await fs.stat(filePath);
    if (st.size > MAX_READ_BYTES) {
      throw new Error(
        `session file is ${Math.round(st.size / 1024 / 1024)}MB (max 50MB) — start a new session with /new`,
      );
    }
    const text = await fs.readFile(filePath, 'utf8');
    return parseEntries(text);
  }
}

export function parseEntries(text: string): { entries: SessionEntry[]; warnings: string[] } {
  const entries: SessionEntry[] = [];
  const warnings: string[] = [];
  const lines = text.split('\n');

  for (let i = 0; i < lines.length; i++) {
    const line = (lines[i] as string).trim();
    if (line === '') continue;
    let raw: unknown;
    try {
      raw = JSON.parse(line);
    } catch {
      const isLastContentLine = lines.slice(i + 1).every((l) => l.trim() === '');
      warnings.push(
        isLastContentLine
          ? `dropped truncated final line ${i + 1} (likely interrupted write)`
          : `dropped unparseable line ${i + 1}`,
      );
      continue;
    }
    const parsed = SessionEntrySchema.safeParse(raw);
    if (!parsed.success) {
      warnings.push(`dropped unrecognized entry at line ${i + 1}`);
      continue;
    }
    entries.push(parsed.data);
  }
  return { entries, warnings };
}
