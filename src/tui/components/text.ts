import { wrapAnsi } from '../text/wrap.js';
import type { Component, RenderContext } from './component.js';

/** Static styled text block (wrapped to width). */
export class TextBlock implements Component {
  constructor(private text: string) {}

  setText(text: string): void {
    this.text = text;
  }

  render(ctx: RenderContext): string[] {
    if (this.text === '') return [];
    return wrapAnsi(this.text, ctx.width);
  }
}
