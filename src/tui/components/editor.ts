import type { Key } from '../term/keys.js';
import { graphemeWidth, graphemes } from '../text/width.js';
import type { Component, CursorPos, RenderContext } from './component.js';

export interface HistoryProvider {
  /** Oldest → newest. */
  list(): string[];
  push(text: string): void;
}

const PREFIX_WIDTH = 2;
const WORD_RE = /[A-Za-z0-9_]/;

/**
 * Multiline input editor. Enter submits; Alt+Enter / Ctrl+J / Shift+Enter /
 * trailing-backslash+Enter insert a newline. Logical lines hard-wrap at the
 * terminal width; cursor math mirrors the wrap exactly.
 */
export class Editor implements Component {
  private lines: string[] = [''];
  private cur = { line: 0, col: 0 }; // col in code units, snapped to grapheme bounds
  private historyIndex: number | null = null;
  private draft = '';

  constructor(
    private opts: {
      onSubmit(text: string): void;
      history?: HistoryProvider;
      placeholder?: string;
      /** Inspect a key before default handling; return true when consumed. */
      onKey?(ev: Key, editor: Editor): boolean;
      onChange?(editor: Editor): void;
    },
  ) {}

  // ---- public API -----------------------------------------------------------

  getText(): string {
    return this.lines.join('\n');
  }

  setText(text: string): void {
    this.lines = text.split('\n');
    const lastLine = this.lines[this.lines.length - 1] as string;
    this.cur = { line: this.lines.length - 1, col: lastLine.length };
  }

  clear(): void {
    this.lines = [''];
    this.cur = { line: 0, col: 0 };
    this.historyIndex = null;
  }

  get isEmpty(): boolean {
    return this.lines.length === 1 && this.lines[0] === '';
  }

  /** Text on the cursor's logical line before the cursor (autocomplete hook). */
  textBeforeCursor(): string {
    return (this.lines[this.cur.line] as string).slice(0, this.cur.col);
  }

  get cursorLine(): number {
    return this.cur.line;
  }

  /** Replace [start, cursor) on the current line (autocomplete acceptance). */
  replaceBeforeCursor(start: number, replacement: string): void {
    const line = this.lines[this.cur.line] as string;
    this.lines[this.cur.line] = line.slice(0, start) + replacement + line.slice(this.cur.col);
    this.cur.col = start + replacement.length;
    this.changed();
  }

  // ---- input ------------------------------------------------------------------

  handleInput(ev: Key): boolean {
    if (this.opts.onKey?.(ev, this)) return true;

    if (ev.kind === 'text') {
      this.insert(ev.text);
      return true;
    }
    if (ev.kind === 'paste') {
      this.insert(ev.text);
      return true;
    }

    const { name, ctrl, alt } = ev;

    // newline variants
    if ((name === 'enter' && (alt || ev.shift)) || (name === 'j' && ctrl)) {
      this.insert('\n');
      return true;
    }
    if (name === 'enter') {
      const line = this.lines[this.cur.line] as string;
      if (line.endsWith('\\') && this.cur.col === line.length) {
        this.lines[this.cur.line] = line.slice(0, -1);
        this.cur.col = line.length - 1;
        this.insert('\n');
        return true;
      }
      const text = this.getText();
      if (text.trim() === '') return true;
      this.opts.history?.push(text);
      this.clear();
      this.opts.onSubmit(text);
      return true;
    }

    switch (true) {
      case name === 'left' && !ctrl && !alt:
        this.moveGrapheme(-1);
        return true;
      case name === 'right' && !ctrl && !alt:
        this.moveGrapheme(1);
        return true;
      case name === 'b' && ctrl:
        this.moveGrapheme(-1);
        return true;
      case name === 'f' && ctrl:
        this.moveGrapheme(1);
        return true;
      case (name === 'left' && (alt || ctrl)) || (name === 'b' && alt):
        this.moveWord(-1);
        return true;
      case (name === 'right' && (alt || ctrl)) || (name === 'f' && alt):
        this.moveWord(1);
        return true;
      case name === 'home' || (name === 'a' && ctrl):
        this.cur.col = 0;
        return true;
      case name === 'end' || (name === 'e' && ctrl):
        this.cur.col = (this.lines[this.cur.line] as string).length;
        return true;
      case name === 'up':
        return this.moveVertical(-1);
      case name === 'down':
        return this.moveVertical(1);
      case name === 'backspace' && !alt:
      case name === 'h' && ctrl:
        this.deleteBack();
        return true;
      case name === 'delete':
      case name === 'd' && ctrl && !this.isEmpty:
        this.deleteForward();
        return true;
      case (name === 'backspace' && alt) || (name === 'w' && ctrl):
        this.deleteWordBack();
        return true;
      case name === 'u' && ctrl:
        this.killToLineStart();
        return true;
      case name === 'k' && ctrl:
        this.killToLineEnd();
        return true;
      default:
        return false;
    }
  }

  // ---- editing ops ---------------------------------------------------------

  insert(text: string): void {
    const clean = text.replace(/\r\n?/g, '\n').replace(/\t/g, '  ');
    const parts = clean.split('\n');
    const line = this.lines[this.cur.line] as string;
    const before = line.slice(0, this.cur.col);
    const after = line.slice(this.cur.col);

    if (parts.length === 1) {
      this.lines[this.cur.line] = before + parts[0] + after;
      this.cur.col = before.length + (parts[0] as string).length;
    } else {
      const inserted = [
        before + (parts[0] as string),
        ...parts.slice(1, -1),
        (parts[parts.length - 1] as string) + after,
      ];
      this.lines.splice(this.cur.line, 1, ...inserted);
      this.cur.line += parts.length - 1;
      this.cur.col = (parts[parts.length - 1] as string).length;
    }
    this.changed();
  }

  private deleteBack(): void {
    if (this.cur.col > 0) {
      const line = this.lines[this.cur.line] as string;
      const gs = graphemes(line.slice(0, this.cur.col));
      const last = gs[gs.length - 1] as string;
      this.lines[this.cur.line] = line.slice(0, this.cur.col - last.length) + line.slice(this.cur.col);
      this.cur.col -= last.length;
    } else if (this.cur.line > 0) {
      const prev = this.lines[this.cur.line - 1] as string;
      const current = this.lines[this.cur.line] as string;
      this.lines.splice(this.cur.line - 1, 2, prev + current);
      this.cur.line--;
      this.cur.col = prev.length;
    }
    this.changed();
  }

  private deleteForward(): void {
    const line = this.lines[this.cur.line] as string;
    if (this.cur.col < line.length) {
      const gs = graphemes(line.slice(this.cur.col));
      const first = gs[0] as string;
      this.lines[this.cur.line] = line.slice(0, this.cur.col) + line.slice(this.cur.col + first.length);
    } else if (this.cur.line < this.lines.length - 1) {
      const next = this.lines[this.cur.line + 1] as string;
      this.lines.splice(this.cur.line, 2, line + next);
    }
    this.changed();
  }

  private deleteWordBack(): void {
    if (this.cur.col === 0) {
      this.deleteBack();
      return;
    }
    const line = this.lines[this.cur.line] as string;
    let i = this.cur.col;
    while (i > 0 && !WORD_RE.test(line[i - 1] as string)) i--;
    while (i > 0 && WORD_RE.test(line[i - 1] as string)) i--;
    this.lines[this.cur.line] = line.slice(0, i) + line.slice(this.cur.col);
    this.cur.col = i;
    this.changed();
  }

  private killToLineStart(): void {
    const line = this.lines[this.cur.line] as string;
    this.lines[this.cur.line] = line.slice(this.cur.col);
    this.cur.col = 0;
    this.changed();
  }

  private killToLineEnd(): void {
    const line = this.lines[this.cur.line] as string;
    this.lines[this.cur.line] = line.slice(0, this.cur.col);
    this.changed();
  }

  // ---- movement --------------------------------------------------------------

  private moveGrapheme(dir: -1 | 1): void {
    const line = this.lines[this.cur.line] as string;
    if (dir === -1) {
      if (this.cur.col > 0) {
        const gs = graphemes(line.slice(0, this.cur.col));
        this.cur.col -= (gs[gs.length - 1] as string).length;
      } else if (this.cur.line > 0) {
        this.cur.line--;
        this.cur.col = (this.lines[this.cur.line] as string).length;
      }
    } else {
      if (this.cur.col < line.length) {
        const gs = graphemes(line.slice(this.cur.col));
        this.cur.col += (gs[0] as string).length;
      } else if (this.cur.line < this.lines.length - 1) {
        this.cur.line++;
        this.cur.col = 0;
      }
    }
  }

  private moveWord(dir: -1 | 1): void {
    const line = this.lines[this.cur.line] as string;
    let i = this.cur.col;
    if (dir === -1) {
      while (i > 0 && !WORD_RE.test(line[i - 1] as string)) i--;
      while (i > 0 && WORD_RE.test(line[i - 1] as string)) i--;
    } else {
      while (i < line.length && !WORD_RE.test(line[i] as string)) i++;
      while (i < line.length && WORD_RE.test(line[i] as string)) i++;
    }
    this.cur.col = i;
  }

  private moveVertical(dir: -1 | 1): boolean {
    if (dir === -1) {
      if (this.cur.line > 0) {
        this.cur.line--;
        this.cur.col = Math.min(this.cur.col, (this.lines[this.cur.line] as string).length);
        return true;
      }
      return this.historyPrev();
    }
    if (this.cur.line < this.lines.length - 1) {
      this.cur.line++;
      this.cur.col = Math.min(this.cur.col, (this.lines[this.cur.line] as string).length);
      return true;
    }
    return this.historyNext();
  }

  // ---- history ---------------------------------------------------------------

  private historyPrev(): boolean {
    const entries = this.opts.history?.list() ?? [];
    if (entries.length === 0) return true;
    if (this.historyIndex === null) {
      this.draft = this.getText();
      this.historyIndex = entries.length - 1;
    } else if (this.historyIndex > 0) {
      this.historyIndex--;
    } else {
      return true;
    }
    this.setText(entries[this.historyIndex] as string);
    return true;
  }

  private historyNext(): boolean {
    if (this.historyIndex === null) return true;
    const entries = this.opts.history?.list() ?? [];
    if (this.historyIndex < entries.length - 1) {
      this.historyIndex++;
      this.setText(entries[this.historyIndex] as string);
    } else {
      this.historyIndex = null;
      this.setText(this.draft);
    }
    return true;
  }

  private changed(): void {
    this.historyIndex = null;
    this.opts.onChange?.(this);
  }

  // ---- rendering --------------------------------------------------------------

  render(ctx: RenderContext): string[] {
    const avail = Math.max(8, ctx.width - PREFIX_WIDTH);
    const prefix = ctx.theme.accent(ctx.theme.glyphs.promptArrow) + ' ';
    const contPrefix = '  ';

    if (this.isEmpty && this.opts.placeholder) {
      return [prefix + ctx.theme.dim(this.opts.placeholder)];
    }

    const out: string[] = [];
    this.lines.forEach((line, li) => {
      const segments = hardWrapSegments(line, avail);
      segments.forEach((seg, si) => {
        out.push((li === 0 && si === 0 ? prefix : contPrefix) + seg);
      });
    });
    return out;
  }

  getCursor(ctx: RenderContext): CursorPos {
    const avail = Math.max(8, ctx.width - PREFIX_WIDTH);
    let row = 0;
    for (let li = 0; li < this.cur.line; li++) {
      row += hardWrapSegments(this.lines[li] as string, avail).length;
    }
    const line = this.lines[this.cur.line] as string;
    const before = line.slice(0, this.cur.col);

    // walk the wrap of the current line to find the cursor's segment
    let segRow = 0;
    let colWidth = 0;
    let widthInSeg = 0;
    for (const g of graphemes(before)) {
      const gw = graphemeWidth(g);
      if (widthInSeg + gw > avail) {
        segRow++;
        widthInSeg = 0;
      }
      widthInSeg += gw;
    }
    colWidth = widthInSeg;
    return { row: row + segRow, col: PREFIX_WIDTH + colWidth };
  }
}

/** Hard-wrap a plain line into width-bounded segments (no word breaking). */
export function hardWrapSegments(line: string, width: number): string[] {
  if (line === '') return [''];
  const segs: string[] = [];
  let current = '';
  let currentWidth = 0;
  for (const g of graphemes(line)) {
    const gw = graphemeWidth(g);
    if (currentWidth + gw > width && current !== '') {
      segs.push(current);
      current = '';
      currentWidth = 0;
    }
    current += g;
    currentWidth += gw;
  }
  segs.push(current);
  return segs;
}
