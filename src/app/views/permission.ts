import type { PermissionDecision, PermissionRequest } from '../../engine/events.js';
import type { Component, RenderContext } from '../../tui/components/component.js';
import { SelectList } from '../../tui/components/select-list.js';
import { renderMarkdown } from '../../tui/markdown/markdown.js';
import type { Key } from '../../tui/term/keys.js';
import { truncateAnsi, wrapAnsi } from '../../tui/text/wrap.js';

/**
 * Inline permission dialog: header + detail + selectable options with
 * y / n / a hotkeys. The engine blocks awaiting respond(); the UI keeps
 * painting (spinners tick) because nothing here blocks the event loop.
 */
export class PermissionPrompt implements Component {
  private list: SelectList<string>;

  constructor(
    private request: PermissionRequest,
    private respond: (decision: PermissionDecision) => void,
  ) {
    this.list = new SelectList<string>({
      items: request.options.map((o) => ({ label: o.label, value: o.id })),
      onAccept: (item) => this.choose(item.value),
      onCancel: () => this.choose('deny'),
      onKey: (ev) => {
        if (ev.kind === 'text') {
          const c = ev.text.toLowerCase();
          if (c === 'y') return this.choose('allow'), true;
          if (c === 'n') return this.choose('deny'), true;
          if (c === 'a') return this.choose('allow-always'), true;
        }
        return false;
      },
    });
  }

  private choose(option: string): boolean {
    if (option === 'allow-always') this.respond({ behavior: 'allow', remember: true });
    else if (option === 'allow') this.respond({ behavior: 'allow' });
    else this.respond({ behavior: 'deny' });
    return true;
  }

  handleInput(ev: Key): boolean {
    return this.list.handleInput(ev);
  }

  render(ctx: RenderContext): string[] {
    const t = ctx.theme;
    const isPlan = this.request.kind === 'plan';
    const out: string[] = [];
    out.push(
      truncateAnsi(t.warning(`● ${isPlan ? 'plan ready' : `permission: ${this.request.summary}`}`), ctx.width),
    );
    if (this.request.detail && this.request.detail !== this.request.summary) {
      if (isPlan) {
        const rendered = renderMarkdown(this.request.detail, Math.max(20, ctx.width - 2), ctx.theme);
        const maxLines = 16;
        out.push(...rendered.slice(0, maxLines).map((l) => `  ${l}`));
        if (rendered.length > maxLines) {
          out.push(t.dim(`  … ${rendered.length - maxLines} more lines (saved to the plan file)`));
        }
      } else {
        const detailLines = this.request.detail.split('\n').slice(0, 6);
        for (const line of detailLines) {
          out.push(...wrapAnsi(t.dim(`  ${line}`), ctx.width).slice(0, 2));
        }
      }
    }
    out.push(...this.list.render(ctx));
    out.push(
      truncateAnsi(
        t.dim(isPlan ? '  enter/y approve · n keep planning · arrows choose' : '  y allow · n deny · a always · esc deny'),
        ctx.width,
      ),
    );
    return out;
  }
}
