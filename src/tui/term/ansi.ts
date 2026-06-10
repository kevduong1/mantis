/** ANSI escape sequence builders. Pure string functions — no terminal state. */

export const ESC = '\x1b';
export const CSI = `${ESC}[`;

export const HIDE_CURSOR = `${CSI}?25l`;
export const SHOW_CURSOR = `${CSI}?25h`;

/** Synchronized output (mode 2026): batch a frame into one visual update. */
export const SYNC_BEGIN = `${CSI}?2026h`;
export const SYNC_END = `${CSI}?2026l`;

export const BRACKETED_PASTE_ON = `${CSI}?2004h`;
export const BRACKETED_PASTE_OFF = `${CSI}?2004l`;

export const SGR_RESET = `${CSI}0m`;

/** Erase from cursor to end of line. */
export const ERASE_LINE_END = `${CSI}0K`;
/** Erase from cursor to end of screen. */
export const ERASE_DOWN = `${CSI}0J`;

export function cursorUp(n: number): string {
  return n > 0 ? `${CSI}${n}A` : '';
}

export function cursorDown(n: number): string {
  return n > 0 ? `${CSI}${n}B` : '';
}

export function cursorForward(n: number): string {
  return n > 0 ? `${CSI}${n}C` : '';
}

/** Relative vertical move (negative = up). */
export function cursorMoveRows(delta: number): string {
  if (delta > 0) return cursorDown(delta);
  if (delta < 0) return cursorUp(-delta);
  return '';
}
