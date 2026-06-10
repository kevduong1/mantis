import { stripVTControlCharacters } from 'node:util';
import type { Caps } from '../src/tui/term/caps.js';
import type { Key } from '../src/tui/term/keys.js';
import type { Terminal } from '../src/tui/term/terminal.js';

/**
 * Test terminal: interprets the ANSI subset the renderer emits (relative
 * cursor moves, CR/LF, EL, ED, SGR-passthrough, sync markers) into a screen
 * grid + scrollback, turning renderer behavior into plain data assertions.
 */
export class FakeTerm implements Terminal {
  caps: Caps = { colors: 0, unicode: true };
  cols: number;
  rows: number;

  screen: string[] = [];
  scrollback: string[] = [];
  writes: string[] = [];
  syncBegins = 0;
  syncEnds = 0;
  cursorRow = 0;
  cursorCol = 0;
  cursorVisible = true;

  private buffer = '';
  private inputCbs: Array<(ev: Key) => void> = [];
  private resizeCbs: Array<() => void> = [];

  constructor(opts: { cols?: number; rows?: number } = {}) {
    this.cols = opts.cols ?? 80;
    this.rows = opts.rows ?? 24;
    this.screen = Array.from({ length: this.rows }, () => '');
  }

  write(s: string): void {
    this.buffer += s;
  }

  flush(): void {
    if (this.buffer === '') return;
    const out = this.buffer;
    this.buffer = '';
    this.writes.push(out);
    this.interpret(out);
  }

  onInput(cb: (ev: Key) => void): void {
    this.inputCbs.push(cb);
  }

  onResize(cb: () => void): void {
    this.resizeCbs.push(cb);
  }

  start(): void {}
  stop(): void {}

  // -- test helpers -----------------------------------------------------------

  sendKey(ev: Key): void {
    for (const cb of this.inputCbs) cb(ev);
  }

  resize(cols: number, rows: number): void {
    this.cols = cols;
    this.rows = rows;
    for (const cb of this.resizeCbs) cb();
  }

  /** Non-empty screen rows (trailing blank rows trimmed). */
  visibleScreen(): string[] {
    const out = [...this.screen];
    while (out.length > 0 && out[out.length - 1] === '') out.pop();
    return out;
  }

  get totalBytesWritten(): number {
    return this.writes.reduce((acc, w) => acc + w.length, 0);
  }

  // -- ANSI interpreter ---------------------------------------------------------

  private interpret(data: string): void {
    let i = 0;
    while (i < data.length) {
      const ch = data[i] as string;
      if (ch === '\x1b') {
        const m = /^\x1b\[([0-9;?]*)([A-Za-z])/.exec(data.slice(i));
        if (m) {
          this.applyCsi(m[1] as string, m[2] as string);
          i += m[0].length;
          continue;
        }
        i++; // lone ESC — skip
        continue;
      }
      if (ch === '\r') {
        this.cursorCol = 0;
        i++;
        continue;
      }
      if (ch === '\n') {
        this.lineFeed();
        i++;
        continue;
      }
      // printable run until next control char
      let j = i;
      while (j < data.length && data[j] !== '\x1b' && data[j] !== '\r' && data[j] !== '\n') j++;
      this.writeText(data.slice(i, j));
      i = j;
    }
  }

  private applyCsi(params: string, final: string): void {
    const n = Number(params.split(';')[0] || '1');
    switch (final) {
      case 'A':
        this.cursorRow = Math.max(0, this.cursorRow - n);
        break;
      case 'B':
        this.cursorRow = Math.min(this.rows - 1, this.cursorRow + n);
        break;
      case 'C':
        this.cursorCol += n;
        break;
      case 'D':
        this.cursorCol = Math.max(0, this.cursorCol - n);
        break;
      case 'K': {
        // 0K: erase from cursor to end of line
        const row = this.screen[this.cursorRow] ?? '';
        this.screen[this.cursorRow] = row.slice(0, this.cursorCol);
        break;
      }
      case 'J': {
        // 0J: erase from cursor to end of screen
        const row = this.screen[this.cursorRow] ?? '';
        this.screen[this.cursorRow] = row.slice(0, this.cursorCol);
        for (let r = this.cursorRow + 1; r < this.rows; r++) this.screen[r] = '';
        break;
      }
      case 'h':
        if (params === '?2026') this.syncBegins++;
        if (params === '?25') this.cursorVisible = true;
        break;
      case 'l':
        if (params === '?2026') this.syncEnds++;
        if (params === '?25') this.cursorVisible = false;
        break;
      case 'm':
        break; // SGR — stripped (FakeTerm stores plain text)
      default:
        break;
    }
  }

  private lineFeed(): void {
    if (this.cursorRow === this.rows - 1) {
      // scroll: top row flows into scrollback
      this.scrollback.push(this.screen.shift() ?? '');
      this.screen.push('');
    } else {
      this.cursorRow++;
    }
    this.cursorCol = 0; // ONLCR behavior: \n acts as CR+LF
  }

  private writeText(text: string): void {
    const clean = stripVTControlCharacters(text);
    if (clean === '') return;
    const row = this.screen[this.cursorRow] ?? '';
    const padded = row.length < this.cursorCol ? row + ' '.repeat(this.cursorCol - row.length) : row;
    this.screen[this.cursorRow] =
      padded.slice(0, this.cursorCol) + clean + padded.slice(this.cursorCol + clean.length);
    this.cursorCol += clean.length;
  }
}
