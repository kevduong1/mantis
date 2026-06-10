import fs from 'node:fs';
import path from 'node:path';

/**
 * Minimal leveled file logger. Never writes to stdout/stderr — the TUI owns
 * the terminal. Disabled until init() is called with a path.
 */
type Level = 'debug' | 'info' | 'warn' | 'error';

let stream: fs.WriteStream | null = null;

export function initLog(filePath: string): void {
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    stream = fs.createWriteStream(filePath, { flags: 'a' });
  } catch {
    stream = null;
  }
}

export function closeLog(): void {
  stream?.end();
  stream = null;
}

export function log(level: Level, msg: string, data?: unknown): void {
  if (!stream) return;
  const line: Record<string, unknown> = { ts: new Date().toISOString(), level, msg };
  if (data !== undefined) line.data = data;
  try {
    stream.write(`${JSON.stringify(line)}\n`);
  } catch {
    // never let logging break the engine
  }
}
