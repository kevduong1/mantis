import {
  ERASE_DOWN,
  ERASE_LINE_END,
  HIDE_CURSOR,
  SHOW_CURSOR,
  SYNC_BEGIN,
  SYNC_END,
  cursorForward,
  cursorMoveRows,
  cursorUp,
} from '../term/ansi.js';
import type { Terminal } from '../term/terminal.js';

export interface CursorTarget {
  /** Row within the live region (0-based). */
  row: number;
  /** Visible column (0-based). */
  col: number;
}

/**
 * Live-region diff painter. Invariants the whole design rests on:
 *  - every frame line is pre-wrapped to <= terminal width (1 line == 1 row)
 *  - only relative cursor movement (works in the normal screen buffer)
 *  - each paint is one buffered write inside a synchronized-output block
 *
 * Finalized content is "committed": the live region is erased, committed
 * lines are printed (flowing into native scrollback), and the live frame is
 * repainted below — all in the same write.
 */
export class Renderer {
  private prev: string[] = [];
  private cursorRow = 0;
  private cursorVisible = false;

  constructor(private term: Terminal) {}

  paint(frame: string[], cursor: CursorTarget | null, commits?: string[]): void {
    let buf = SYNC_BEGIN + HIDE_CURSOR;
    let row = this.cursorRow;

    // 1. move to the top of the live region
    buf += cursorUp(row) + '\r';
    row = 0;

    // 2. commit finalized lines into scrollback
    if (commits && commits.length > 0) {
      buf += ERASE_DOWN;
      for (const line of commits) {
        buf += `${line}\n`;
      }
      this.prev = [];
    }

    // 3. rewrite changed lines in the overlapping range
    const common = Math.min(this.prev.length, frame.length);
    for (let i = 0; i < common; i++) {
      if (this.prev[i] === frame[i]) continue;
      buf += cursorMoveRows(i - row);
      row = i;
      buf += `\r${frame[i]}${ERASE_LINE_END}`;
    }

    // 4. grow: new rows are created with \n so the terminal scrolls naturally
    if (frame.length > this.prev.length) {
      if (this.prev.length > 0) {
        buf += cursorMoveRows(this.prev.length - 1 - row);
        row = this.prev.length - 1;
      }
      for (let i = this.prev.length; i < frame.length; i++) {
        if (i === 0) {
          buf += `\r${frame[0]}${ERASE_LINE_END}`;
        } else {
          buf += `\n${frame[i]}${ERASE_LINE_END}`;
          row = i;
        }
      }
    }

    // 5. shrink: erase the leftover rows
    if (frame.length < this.prev.length) {
      const eraseFrom = frame.length;
      buf += cursorMoveRows(eraseFrom - row);
      row = eraseFrom;
      buf += `\r${ERASE_DOWN}`;
    }

    // 6. park the hardware cursor
    const target = cursor && frame.length > 0
      ? { row: clamp(cursor.row, 0, frame.length - 1), col: Math.max(0, cursor.col) }
      : null;
    const parkRow = target ? target.row : Math.max(0, frame.length - 1);
    buf += cursorMoveRows(parkRow - row);
    buf += '\r';
    if (target && target.col > 0) buf += cursorForward(target.col);
    if (target) {
      buf += SHOW_CURSOR;
      this.cursorVisible = true;
    } else {
      this.cursorVisible = false;
    }
    buf += SYNC_END;

    this.term.write(buf);
    this.term.flush();
    this.prev = [...frame];
    this.cursorRow = parkRow;
  }

  /**
   * Resize invalidates all row arithmetic (the terminal may have rewrapped
   * what's on screen). Best effort: erase what we think we own, repaint fresh.
   */
  handleResize(): void {
    let buf = SYNC_BEGIN + HIDE_CURSOR;
    buf += cursorUp(this.cursorRow) + '\r' + ERASE_DOWN + SYNC_END;
    this.term.write(buf);
    this.term.flush();
    this.prev = [];
    this.cursorRow = 0;
    this.cursorVisible = false;
  }

  /** Teardown: erase the live region, leaving scrollback intact. */
  clearLive(finalLines?: string[]): void {
    let buf = SYNC_BEGIN + cursorUp(this.cursorRow) + '\r' + ERASE_DOWN;
    if (finalLines) {
      for (const line of finalLines) buf += `${line}\n`;
    }
    buf += SHOW_CURSOR + SYNC_END;
    this.term.write(buf);
    this.term.flush();
    this.prev = [];
    this.cursorRow = 0;
  }

  get liveLineCount(): number {
    return this.prev.length;
  }
}

function clamp(n: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, n));
}
