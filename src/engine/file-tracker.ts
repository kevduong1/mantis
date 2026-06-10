import fs from 'node:fs/promises';

export type FileFreshness = 'untracked' | 'fresh' | 'stale' | 'missing';

/**
 * Tracks {mtime,size} at the moment a file was last read by the model.
 * write/edit consult this to enforce read-before-write and staleness guards.
 */
export class FileTracker {
  private seen = new Map<string, { mtimeMs: number; size: number }>();
  private written = new Set<string>();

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
    this.written.add(absPath);
    await this.recordRead(absPath);
  }

  /** True when the agent wrote this file during the session (line numbers may have drifted). */
  wasWritten(absPath: string): boolean {
    return this.written.has(absPath);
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
