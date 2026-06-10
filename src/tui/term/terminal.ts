import fs from 'node:fs';
import {
  BRACKETED_PASTE_OFF,
  BRACKETED_PASTE_ON,
  SGR_RESET,
  SHOW_CURSOR,
  SYNC_END,
} from './ansi.js';
import { detectCaps, type Caps } from './caps.js';
import { KeyDecoder, type Key } from './keys.js';

export interface Terminal {
  readonly cols: number;
  readonly rows: number;
  readonly caps: Caps;
  write(s: string): void;
  flush(): void;
  onInput(cb: (ev: Key) => void): void;
  onResize(cb: () => void): void;
  start(): void;
  stop(): void;
}

/**
 * The real stdin/stdout terminal: raw mode, buffered frame writes, SIGWINCH,
 * and crash-safe restore (the user's shell must never be left raw/cursorless).
 */
export class RealTerminal implements Terminal {
  readonly caps: Caps = detectCaps();

  private buffer = '';
  private inputCbs: Array<(ev: Key) => void> = [];
  private resizeCbs: Array<() => void> = [];
  private decoder = new KeyDecoder((ev) => {
    for (const cb of this.inputCbs) cb(ev);
  });
  private started = false;
  private restored = false;
  private dataListener = (chunk: Buffer): void => this.decoder.feed(chunk);
  private resizeListener = (): void => {
    for (const cb of this.resizeCbs) cb();
  };

  get cols(): number {
    return process.stdout.columns || 80;
  }

  get rows(): number {
    return process.stdout.rows || 24;
  }

  write(s: string): void {
    this.buffer += s;
  }

  flush(): void {
    if (this.buffer === '') return;
    const out = this.buffer;
    this.buffer = '';
    process.stdout.write(out);
  }

  onInput(cb: (ev: Key) => void): void {
    this.inputCbs.push(cb);
  }

  onResize(cb: () => void): void {
    this.resizeCbs.push(cb);
  }

  start(): void {
    if (this.started) return;
    this.started = true;

    if (process.stdin.isTTY) process.stdin.setRawMode(true);
    process.stdin.resume();
    process.stdin.on('data', this.dataListener);
    process.stdout.on('resize', this.resizeListener);
    process.stdout.write(BRACKETED_PASTE_ON);

    process.on('exit', this.restoreSync);
    process.on('SIGTERM', this.sigExit);
    process.on('SIGHUP', this.sigExit);
    process.on('uncaughtException', this.crash);
    process.on('unhandledRejection', this.crash);
  }

  stop(): void {
    if (!this.started) return;
    this.started = false;
    this.restoreSync();
    process.stdin.off('data', this.dataListener);
    process.stdout.off('resize', this.resizeListener);
    process.stdin.pause();
    this.decoder.dispose();
    process.off('exit', this.restoreSync);
    process.off('SIGTERM', this.sigExit);
    process.off('SIGHUP', this.sigExit);
    process.off('uncaughtException', this.crash);
    process.off('unhandledRejection', this.crash);
  }

  /** Synchronous restore — safe to call from exit/crash handlers. */
  private restoreSync = (): void => {
    if (this.restored) return;
    this.restored = true;
    try {
      fs.writeSync(1, SYNC_END + SHOW_CURSOR + SGR_RESET + BRACKETED_PASTE_OFF + '\n');
    } catch {
      // stdout gone — nothing to restore onto
    }
    try {
      if (process.stdin.isTTY) process.stdin.setRawMode(false);
    } catch {
      // ignore
    }
  };

  private sigExit = (): void => {
    this.restoreSync();
    process.exit(130);
  };

  private crash = (err: unknown): void => {
    this.restoreSync();
    const detail = err instanceof Error ? (err.stack ?? err.message) : String(err);
    try {
      fs.writeSync(2, `\nmantis crashed: ${detail}\n`);
    } catch {
      // nothing more we can do
    }
    process.exit(1);
  };
}
