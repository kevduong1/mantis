import { SGR_RESET } from '../term/ansi.js';
import { graphemeWidth, graphemes, stringWidth } from './width.js';

/**
 * ANSI-aware wrapping. Every output line is self-contained: active SGR styles
 * are re-emitted at continuation-line starts and reset at each line end, so
 * the renderer can rewrite any single line independently.
 */

const SGR_RE = /\x1b\[[0-9;]*m/;
const TOKEN_RE = /(\x1b\[[0-9;]*m)|(\s+)|([^\s\x1b]+)/g;

interface SgrState {
  codes: string[];
}

function applySgr(state: SgrState, seq: string): void {
  if (seq === SGR_RESET || seq === '\x1b[m') {
    state.codes = [];
  } else {
    state.codes.push(seq);
  }
}

function openCodes(state: SgrState): string {
  return state.codes.join('');
}

/** Word-wraps to `width` columns. Hard-breaks words longer than a line. */
export function wrapAnsi(text: string, width: number): string[] {
  if (width <= 0) return [text];
  const out: string[] = [];
  const state: SgrState = { codes: [] };

  for (const rawLine of text.split('\n')) {
    out.push(...wrapSingleLine(rawLine, width, state));
  }
  return out;
}

function wrapSingleLine(line: string, width: number, state: SgrState): string[] {
  if (line === '') return [''];

  const lines: string[] = [];
  let current = openCodes(state);
  let currentWidth = 0;
  let anyStyle = state.codes.length > 0;

  const pushLine = (): void => {
    const trimmed = current.replace(/ +$/, ''); // no trailing spaces at wrap points
    lines.push(anyStyle || SGR_RE.test(trimmed) ? trimmed + SGR_RESET : trimmed);
    current = openCodes(state);
    anyStyle = state.codes.length > 0;
    currentWidth = 0;
  };

  const append = (chunk: string, w: number): void => {
    current += chunk;
    currentWidth += w;
  };

  TOKEN_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = TOKEN_RE.exec(line)) !== null) {
    const [, sgr, space, word] = m;
    if (sgr) {
      applySgr(state, sgr);
      current += sgr;
      anyStyle = true;
      continue;
    }
    if (space) {
      // collapse trailing spaces at the wrap point instead of overflowing
      const w = stringWidth(space);
      if (currentWidth + w <= width) append(space, w);
      else pushLine();
      continue;
    }
    if (word) {
      const w = stringWidth(word);
      if (currentWidth + w <= width) {
        append(word, w);
      } else if (w <= width) {
        pushLine();
        append(word, w);
      } else {
        // hard-break an over-long word at grapheme boundaries
        for (const g of graphemes(word)) {
          const gw = graphemeWidth(g);
          if (currentWidth + gw > width) pushLine();
          append(g, gw);
        }
      }
    }
  }
  pushLine();
  return lines;
}

/** Truncates to `width` columns, appending an ellipsis when cut. */
export function truncateAnsi(text: string, width: number, ellipsis = '…'): string {
  if (stringWidth(text) <= width) return text;
  const ellipsisWidth = stringWidth(ellipsis);
  const budget = Math.max(0, width - ellipsisWidth);

  let out = '';
  let used = 0;
  const state: SgrState = { codes: [] };
  const re = /(\x1b\[[0-9;]*m)|([^\x1b]+)/g;
  let m: RegExpExecArray | null;
  outer: while ((m = re.exec(text)) !== null) {
    const [, sgr, chunk] = m;
    if (sgr) {
      applySgr(state, sgr);
      out += sgr;
      continue;
    }
    for (const g of graphemes(chunk ?? '')) {
      const gw = graphemeWidth(g);
      if (used + gw > budget) break outer;
      out += g;
      used += gw;
    }
  }
  return out + ellipsis + (SGR_RE.test(out) ? SGR_RESET : '');
}

/** Pads with spaces to exactly `width` visible columns (truncating if over). */
export function padEndAnsi(text: string, width: number): string {
  const w = stringWidth(text);
  if (w > width) return truncateAnsi(text, width);
  return text + ' '.repeat(width - w);
}
