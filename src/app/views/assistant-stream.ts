import type { Component, RenderContext } from '../../tui/components/component.js';
import { wrapAnsi } from '../../tui/text/wrap.js';

/**
 * Live view of the currently streaming assistant message. Rendered fresh
 * each frame; the controller commits the final text to scrollback and
 * removes this view when the message completes.
 */
export class AssistantStreamView implements Component {
  private buffer = '';

  append(delta: string): void {
    this.buffer += delta;
  }

  get text(): string {
    return this.buffer;
  }

  render(ctx: RenderContext): string[] {
    if (this.buffer === '') return [];
    // Plain text for now (the markdown renderer lands in a later phase) —
    // strip carriage returns so partial progress bars don't smear.
    const clean = this.buffer.replace(/\r/g, '');
    return wrapAnsi(clean, ctx.width);
  }
}
