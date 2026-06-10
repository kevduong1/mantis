import type { Key } from '../term/keys.js';
import { truncateAnsi } from '../text/wrap.js';
import type { Component, RenderContext } from './component.js';

export interface SelectItem<T = unknown> {
  label: string;
  detail?: string;
  value: T;
}

/**
 * Generic scrollable selectable list — the basis of the permission prompt,
 * session picker, and autocomplete popup.
 */
export class SelectList<T = unknown> implements Component {
  selected = 0;
  private scrollTop = 0;

  constructor(
    private opts: {
      items: SelectItem<T>[];
      maxVisible?: number;
      onAccept(item: SelectItem<T>): void;
      onCancel?(): void;
      /** Extra key handling (e.g. y/n hotkeys); return true when consumed. */
      onKey?(ev: Key, list: SelectList<T>): boolean;
      title?: string;
    },
  ) {}

  get items(): SelectItem<T>[] {
    return this.opts.items;
  }

  setItems(items: SelectItem<T>[]): void {
    this.opts.items = items;
    this.selected = Math.min(this.selected, Math.max(0, items.length - 1));
  }

  current(): SelectItem<T> | undefined {
    return this.opts.items[this.selected];
  }

  move(delta: number): void {
    const n = this.opts.items.length;
    if (n === 0) return;
    this.selected = (this.selected + delta + n) % n;
  }

  handleInput(ev: Key): boolean {
    if (this.opts.onKey?.(ev, this)) return true;
    if (ev.kind !== 'key') return true; // swallow text while a list is focused
    switch (ev.name) {
      case 'up':
        this.move(-1);
        return true;
      case 'down':
        this.move(1);
        return true;
      case 'enter': {
        const item = this.current();
        if (item) this.opts.onAccept(item);
        return true;
      }
      case 'escape':
        this.opts.onCancel?.();
        return true;
      default:
        return true;
    }
  }

  render(ctx: RenderContext): string[] {
    const out: string[] = [];
    const maxVisible = this.opts.maxVisible ?? 8;
    if (this.opts.title) out.push(truncateAnsi(ctx.theme.accent(this.opts.title), ctx.width));

    if (this.selected < this.scrollTop) this.scrollTop = this.selected;
    if (this.selected >= this.scrollTop + maxVisible) this.scrollTop = this.selected - maxVisible + 1;

    const visible = this.opts.items.slice(this.scrollTop, this.scrollTop + maxVisible);
    visible.forEach((item, i) => {
      const idx = this.scrollTop + i;
      const isSelected = idx === this.selected;
      const pointer = isSelected ? ctx.theme.accent(ctx.theme.glyphs.pointer) : ' ';
      const label = isSelected ? ctx.theme.selection(` ${item.label} `) : ` ${item.label} `;
      const detail = item.detail ? ctx.theme.dim(` ${item.detail}`) : '';
      out.push(truncateAnsi(`${pointer}${label}${detail}`, ctx.width));
    });

    if (this.opts.items.length > maxVisible) {
      out.push(
        ctx.theme.dim(
          `  ${this.selected + 1}/${this.opts.items.length}`,
        ),
      );
    }
    return out;
  }
}
