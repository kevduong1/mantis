import type { Component, RenderContext } from '../../tui/components/component.js';
import { padEndAnsi, truncateAnsi } from '../../tui/text/wrap.js';

export interface StatusModel {
  model: string;
  mode: string;
  contextPct?: number;
  hint?: string;
  busy?: boolean;
}

/** Bottom status line: model · mode · context% · transient hints. */
export class StatusBar implements Component {
  private state: StatusModel = { model: '', mode: 'ask' };
  private hintTimer: NodeJS.Timeout | null = null;
  private invalidateFn: (() => void) | null = null;

  attach(ui: { invalidate(): void }): void {
    this.invalidateFn = () => ui.invalidate();
  }

  detach(): void {
    if (this.hintTimer) clearTimeout(this.hintTimer);
  }

  update(patch: Partial<StatusModel>): void {
    this.state = { ...this.state, ...patch };
    this.invalidateFn?.();
  }

  /** Show a transient hint for `ms` milliseconds. */
  flashHint(hint: string, ms = 1500): void {
    this.update({ hint });
    if (this.hintTimer) clearTimeout(this.hintTimer);
    this.hintTimer = setTimeout(() => this.update({ hint: undefined }), ms);
    this.hintTimer.unref?.();
  }

  render(ctx: RenderContext): string[] {
    const t = ctx.theme;
    const parts: string[] = [];
    parts.push(t.accent(this.state.model || 'no model'));
    const modeStyle = this.state.mode === 'yolo' ? t.error : this.state.mode === 'plan' ? t.warning : t.dim;
    parts.push(modeStyle(this.state.mode));
    if (this.state.contextPct !== undefined) {
      const pct = Math.round(this.state.contextPct * 100);
      const style = pct >= 85 ? t.error : pct >= 70 ? t.warning : t.dim;
      parts.push(style(`ctx ${pct}%`));
    }
    if (this.state.hint) parts.push(t.warning(this.state.hint));
    else if (this.state.busy) parts.push(t.dim('esc to cancel'));

    const line = parts.join(t.dim(' · '));
    return [padEndAnsi(truncateAnsi(t.dim('─ ') + line, ctx.width), ctx.width)];
  }
}
