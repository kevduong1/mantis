import type { ToolCall, ToolResultMessage } from '../../engine/messages.js';
import type { Component, RenderContext } from '../../tui/components/component.js';
import { truncateAnsi } from '../../tui/text/wrap.js';
import type { Theme } from '../../tui/text/theme.js';

/** One-line summary of a tool call's arguments for display. */
export function summarizeArgs(call: ToolCall): string {
  const args = call.args;
  switch (call.name) {
    case 'read':
    case 'write':
    case 'edit':
      return String(args.path ?? '');
    case 'bash':
      return String(args.command ?? '').replace(/\s+/g, ' ');
    case 'grep':
      return `"${String(args.pattern ?? '')}"${args.path ? ` in ${String(args.path)}` : ''}`;
    case 'glob':
      return String(args.pattern ?? '');
    case 'task':
      return String(args.description ?? '');
    case 'todo_write': {
      const todos = Array.isArray(args.todos) ? args.todos.length : 0;
      return `${todos} item${todos === 1 ? '' : 's'}`;
    }
    default: {
      const text = JSON.stringify(args);
      return text.length > 60 ? `${text.slice(0, 60)}…` : text;
    }
  }
}

/** Live line while a tool call runs. */
export class ToolCallView implements Component {
  constructor(readonly call: ToolCall) {}

  render(ctx: RenderContext): string[] {
    const line = `${ctx.theme.dim('⚒')} ${ctx.theme.toolName(this.call.name)} ${ctx.theme.dim(summarizeArgs(this.call))}`;
    return [truncateAnsi(line, ctx.width)];
  }
}

/** Finalized transcript line for a completed tool call. */
export function toolResultLines(
  theme: Theme,
  call: ToolCall,
  result: ToolResultMessage,
  width: number,
  durationMs: number,
): string[] {
  const mark = result.isError ? theme.error(theme.glyphs.cross) : theme.success(theme.glyphs.check);
  const duration = durationMs >= 100 ? theme.dim(` ${(durationMs / 1000).toFixed(1)}s`) : '';
  const head = `${mark} ${theme.toolName(call.name)} ${theme.dim(summarizeArgs(call))}${duration}`;

  const lines = [truncateAnsi(head, width)];
  const preview = result.content.split('\n')[0] ?? '';
  if (preview.trim() !== '') {
    lines.push(truncateAnsi(`  ${theme.dim(preview)}`, width));
  }
  return lines;
}
