import fs from 'node:fs';
import path from 'node:path';
import type { HistoryProvider } from '../tui/components/editor.js';

const MAX_ENTRIES = 1000;

/**
 * Prompt history persisted one JSON-encoded string per line (newline-safe).
 * Loaded synchronously at startup; appends are fire-and-forget.
 */
export class HistoryStore implements HistoryProvider {
  private entries: string[] = [];

  constructor(private filePath: string) {
    try {
      const text = fs.readFileSync(filePath, 'utf8');
      for (const line of text.split('\n')) {
        if (line.trim() === '') continue;
        try {
          const value: unknown = JSON.parse(line);
          if (typeof value === 'string') this.entries.push(value);
        } catch {
          // skip corrupt line
        }
      }
      if (this.entries.length > MAX_ENTRIES) {
        this.entries = this.entries.slice(-MAX_ENTRIES);
      }
    } catch {
      // no history yet
    }
  }

  list(): string[] {
    return this.entries;
  }

  push(text: string): void {
    // Never persist pasted secrets: "/models <provider> <key>" → "/models <provider>".
    const secret = /^(\/models\s+\S+)\s+\S+/.exec(text);
    if (secret) text = secret[1] as string;
    if (this.entries[this.entries.length - 1] === text) return; // consecutive dedupe
    this.entries.push(text);
    if (this.entries.length > MAX_ENTRIES) this.entries.shift();
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      fs.appendFile(this.filePath, `${JSON.stringify(text)}\n`, () => {});
    } catch {
      // history persistence is best-effort
    }
  }
}
