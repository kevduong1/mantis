import fs from 'node:fs/promises';

export type FileFreshness = 'untracked' | 'fresh' | 'stale' | 'missing';

/**
 * Tracks {mtime,size} at the moment a file was last read by the model.
 * write/edit consult this to enforce read-before-write and staleness guards.
 */
export class FileTracker {
  private seen = new Map<string, { mtimeMs: number; size: number }>();

  async recordRead(absPath: string): Promise<void> {
    try {
      const st = await fs.stat(absPath);
      this.seen.set(absPath, { mtimeMs: st.mtimeMs, size: st.size });
    } catch {
      // file vanished between read and record; treat as untracked
    }
  }

  /** Call after the engine itself writes the file, so its own edit isn't "stale". */
  async recordWrite(absPath: string): Promise<void> {
    await this.recordRead(absPath);
  }

  has(absPath: string): boolean {
    return this.seen.has(absPath);
  }

  async freshness(absPath: string): Promise<FileFreshness> {
    const entry = this.seen.get(absPath);
    if (!entry) return 'untracked';
    try {
      const st = await fs.stat(absPath);
      return st.mtimeMs === entry.mtimeMs && st.size === entry.size ? 'fresh' : 'stale';
    } catch {
      return 'missing';
    }
  }
}
