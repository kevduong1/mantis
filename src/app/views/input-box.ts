import type { Component, CursorPos, RenderContext, UIHandle } from '../../tui/components/component.js';
import { Editor, type HistoryProvider } from '../../tui/components/editor.js';
import {
  fuzzyFilter,
  type CompletionItem,
  type CompletionProvider,
} from '../../tui/components/autocomplete.js';
import type { Key } from '../../tui/term/keys.js';
import { truncateAnsi } from '../../tui/text/wrap.js';

const MAX_POPUP_ITEMS = 8;

/**
 * The input area: editor + autocomplete popup rendered directly above it.
 * While the popup is open, navigation keys route to it; everything else
 * falls through to the editor (which re-triggers completion).
 */
export class InputBox implements Component {
  readonly editor: Editor;
  private items: CompletionItem[] = [];
  private selected = 0;
  private matchStart = 0;
  private generation = 0;
  private ui: UIHandle | null = null;

  constructor(
    private opts: {
      onSubmit(text: string): void;
      history?: HistoryProvider;
      placeholder?: string;
      providers?: CompletionProvider[];
    },
  ) {
    this.editor = new Editor({
      onSubmit: (text) => {
        this.closePopup();
        opts.onSubmit(text);
      },
      history: opts.history,
      placeholder: opts.placeholder,
      onChange: () => this.refreshCompletions(),
    });
  }

  attach(ui: UIHandle): void {
    this.ui = ui;
  }

  get popupOpen(): boolean {
    return this.items.length > 0;
  }

  private closePopup(): void {
    this.items = [];
    this.selected = 0;
  }

  private refreshCompletions(): void {
    const providers = this.opts.providers ?? [];
    const before = this.editor.textBeforeCursor();
    const line = this.editor.cursorLine;
    const generation = ++this.generation;

    for (const provider of providers) {
      const match = provider.match(before, line);
      if (!match) continue;
      const result = provider.complete(match.query);
      if (Array.isArray(result)) {
        this.applyCompletions(generation, match.start, match.query, result);
      } else {
        void result.then((items) => this.applyCompletions(generation, match.start, match.query, items));
      }
      return;
    }
    this.closePopup();
  }

  private applyCompletions(generation: number, start: number, query: string, items: CompletionItem[]): void {
    if (generation !== this.generation) return; // stale async result
    this.matchStart = start;
    this.items = fuzzyFilter(query, items, MAX_POPUP_ITEMS);
    this.selected = 0;
    this.ui?.invalidate(true);
  }

  private accept(): void {
    const item = this.items[this.selected];
    if (!item) return;
    this.closePopup();
    this.generation++; // suppress the onChange retrigger from replace
    this.editor.replaceBeforeCursor(this.matchStart, item.value);
  }

  handleInput(ev: Key): boolean {
    if (this.popupOpen && ev.kind === 'key') {
      switch (ev.name) {
        case 'tab':
          if (!ev.shift) {
            this.accept();
            return true;
          }
          break;
        case 'enter':
          if (!ev.alt && !ev.shift) {
            this.accept();
            return true;
          }
          break;
        case 'up':
          this.selected = (this.selected - 1 + this.items.length) % this.items.length;
          return true;
        case 'down':
          this.selected = (this.selected + 1) % this.items.length;
          return true;
        case 'escape':
          this.closePopup();
          return true;
        default:
          break;
      }
    }
    return this.editor.handleInput(ev);
  }

  render(ctx: RenderContext): string[] {
    const out: string[] = [];
    if (this.popupOpen) {
      this.items.forEach((item, i) => {
        const sel = i === this.selected;
        const pointer = sel ? ctx.theme.accent(ctx.theme.glyphs.pointer) : ' ';
        const label = sel ? ctx.theme.selection(` ${item.label} `) : ` ${item.label} `;
        const detail = item.detail ? ctx.theme.dim(` ${item.detail}`) : '';
        out.push(truncateAnsi(`${pointer}${label}${detail}`, ctx.width));
      });
    }
    out.push(...this.editor.render(ctx));
    return out;
  }

  getCursor(ctx: RenderContext): CursorPos {
    const cursor = this.editor.getCursor(ctx);
    return { row: cursor.row + this.items.length, col: cursor.col };
  }
}
