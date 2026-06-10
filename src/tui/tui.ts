import type { Component, CursorPos, RenderContext } from './components/component.js';
import { Renderer } from './render/renderer.js';
import { FrameScheduler } from './render/scheduler.js';
import type { Key } from './term/keys.js';
import { RealTerminal, type Terminal } from './term/terminal.js';
import { makeTheme, type Theme } from './text/theme.js';

export interface LiveHandle {
  remove(): void;
}

/**
 * The TUI facade: an ordered stack of live components rendered above the
 * terminal's natural scrollback, a focus stack for input routing, and a
 * commit queue for finalized transcript blocks.
 */
export class TUI {
  readonly term: Terminal;
  readonly theme: Theme;

  private live: Component[] = [];
  private focus: Component[] = [];
  private pendingCommits: string[] = [];
  private globalKeyHandlers: Array<(ev: Key) => boolean> = [];
  private renderer: Renderer;
  private scheduler: FrameScheduler;
  private started = false;

  constructor(opts: { term?: Terminal; frameMs?: number } = {}) {
    this.term = opts.term ?? new RealTerminal();
    this.theme = makeTheme(this.term.caps);
    this.renderer = new Renderer(this.term);
    this.scheduler = new FrameScheduler(() => this.flushFrame(), opts.frameMs);
  }

  start(): void {
    if (this.started) return;
    this.started = true;
    this.term.start();
    this.term.onInput((ev) => this.handleKey(ev));
    this.term.onResize(() => {
      this.renderer.handleResize();
      this.invalidate(true);
    });
    this.invalidate(true);
  }

  stop(finalLine?: string): void {
    if (!this.started) return;
    this.started = false;
    this.scheduler.dispose();
    this.renderer.clearLive(finalLine !== undefined ? [finalLine] : undefined);
    this.term.stop();
  }

  get width(): number {
    return this.term.cols;
  }

  addLive(c: Component, opts: { focus?: boolean; before?: Component } = {}): LiveHandle {
    const anchor = opts.before ? this.live.indexOf(opts.before) : -1;
    if (anchor !== -1) this.live.splice(anchor, 0, c);
    else this.live.push(c);
    c.attach?.({ invalidate: (urgent) => this.invalidate(urgent) });
    if (opts.focus) this.pushFocus(c);
    this.invalidate();
    return {
      remove: () => this.removeLive(c),
    };
  }

  removeLive(c: Component): void {
    const idx = this.live.indexOf(c);
    if (idx !== -1) {
      this.live.splice(idx, 1);
      c.detach?.();
    }
    this.popFocus(c);
    this.invalidate();
  }

  /** Queue finalized lines for the scrollback (flushed with the next frame). */
  commit(lines: string[]): void {
    this.pendingCommits.push(...lines);
    this.invalidate(true);
  }

  pushFocus(c: Component): void {
    this.popFocus(c);
    this.focus.push(c);
    this.invalidate();
  }

  popFocus(c?: Component): void {
    if (c === undefined) {
      this.focus.pop();
    } else {
      const idx = this.focus.indexOf(c);
      if (idx !== -1) this.focus.splice(idx, 1);
    }
    this.invalidate();
  }

  get focusTop(): Component | undefined {
    return this.focus[this.focus.length - 1];
  }

  /** Receives key events the focus stack did not consume. */
  onGlobalKey(fn: (ev: Key) => boolean): void {
    this.globalKeyHandlers.push(fn);
  }

  invalidate(urgent = false): void {
    if (this.started) this.scheduler.invalidate(urgent);
  }

  /** Force a full repaint (Ctrl+L). */
  hardRepaint(): void {
    this.renderer.handleResize();
    this.invalidate(true);
  }

  private handleKey(ev: Key): void {
    const top = this.focusTop;
    if (top?.handleInput?.(ev)) {
      this.invalidate(true);
      return;
    }
    for (const handler of this.globalKeyHandlers) {
      if (handler(ev)) {
        this.invalidate(true);
        return;
      }
    }
  }

  private flushFrame(): void {
    const width = this.term.cols;
    const maxRows = Math.max(4, this.term.rows - 1);
    const focusTop = this.focusTop;

    const frame: string[] = [];
    let cursor: CursorPos | null = null;

    for (const c of this.live) {
      const ctx: RenderContext = { width, theme: this.theme, focused: c === focusTop };
      let lines: string[];
      try {
        lines = c.render(ctx);
      } catch {
        lines = [];
      }
      if (c === focusTop && c.getCursor) {
        const pos = c.getCursor(ctx);
        if (pos) cursor = { row: frame.length + pos.row, col: pos.col };
      }
      frame.push(...lines);
    }

    // Crop from the top when too tall — the input area stays pinned.
    let cropped = frame;
    if (frame.length > maxRows) {
      const crop = frame.length - maxRows;
      cropped = frame.slice(crop);
      if (cursor) cursor = cursor.row >= crop ? { row: cursor.row - crop, col: cursor.col } : null;
    }

    const commits = this.pendingCommits;
    this.pendingCommits = [];
    this.renderer.paint(cropped, cursor, commits.length > 0 ? commits : undefined);
  }
}
