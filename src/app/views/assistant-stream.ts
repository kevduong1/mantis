import type { Component, RenderContext } from '../../tui/components/component.js';
import { renderMarkdown } from '../../tui/markdown/markdown.js';

/**
 * Live view of the currently streaming assistant message. The partial buffer
 * is re-rendered as markdown each frame (cheap at chat sizes); the controller
 * commits the final render to scrollback and removes this view.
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
    return renderMarkdown(this.buffer.replace(/\r/g, ''), ctx.width, ctx.theme);
  }
}
