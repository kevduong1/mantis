import type { TodoItem } from '../../engine/messages.js';
import type { Component, RenderContext } from '../../tui/components/component.js';
import { truncateAnsi } from '../../tui/text/wrap.js';

const MAX_VISIBLE = 6;

/** Persistent checklist panel shown while the agent works through todos. */
export class TodoPanel implements Component {
  private todos: TodoItem[] = [];

  setTodos(todos: TodoItem[]): void {
    this.todos = todos;
  }

  get isEmpty(): boolean {
    return this.todos.length === 0;
  }

  render(ctx: RenderContext): string[] {
    if (this.todos.length === 0) return [];
    const t = ctx.theme;
    const done = this.todos.filter((x) => x.status === 'completed').length;
    const out: string[] = [truncateAnsi(t.dim(`todos ${done}/${this.todos.length}`), ctx.width)];

    // active item first, then pending, then most recent completed
    const active = this.todos.filter((x) => x.status === 'in_progress');
    const pending = this.todos.filter((x) => x.status === 'pending');
    const completed = this.todos.filter((x) => x.status === 'completed');
    const ordered = [...active, ...pending, ...completed].slice(0, MAX_VISIBLE);

    for (const item of ordered) {
      let line: string;
      switch (item.status) {
        case 'in_progress':
          line = `${t.accent(t.glyphs.todoActive)} ${item.content}`;
          break;
        case 'completed':
          line = t.dim(`${t.glyphs.todoDone} ${t.s.strikethrough(item.content)}`);
          break;
        default:
          line = t.dim(`${t.glyphs.todoPending} ${item.content}`);
      }
      out.push(truncateAnsi(` ${line}`, ctx.width));
    }
    if (this.todos.length > MAX_VISIBLE) {
      out.push(t.dim(`  +${this.todos.length - MAX_VISIBLE} more`));
    }
    return out;
  }
}
