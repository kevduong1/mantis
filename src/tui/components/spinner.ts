import { truncateAnsi } from '../text/wrap.js';
import type { Component, RenderContext, UIHandle } from './component.js';

/** Animated spinner with a label slot; self-invalidates while attached. */
export class Spinner implements Component {
  private frame = 0;
  private timer: NodeJS.Timeout | null = null;
  private startedAt = Date.now();

  constructor(private label: string = '') {}

  setLabel(label: string): void {
    this.label = label;
  }

  get elapsedSeconds(): number {
    return Math.floor((Date.now() - this.startedAt) / 1000);
  }

  attach(ui: UIHandle): void {
    this.startedAt = Date.now();
    this.timer = setInterval(() => {
      this.frame++;
      ui.invalidate();
    }, 80);
    this.timer.unref?.();
  }

  detach(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  render(ctx: RenderContext): string[] {
    const glyphs = ctx.theme.glyphs.spinner;
    const glyph = glyphs[this.frame % glyphs.length] as string;
    const line = `${ctx.theme.accent(glyph)} ${this.label}`;
    return [truncateAnsi(line, ctx.width)];
  }
}
