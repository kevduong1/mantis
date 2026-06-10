import { z } from 'zod';
import type { TodoItem } from '../engine/messages.js';
import type { ToolDef } from './types.js';

const schema = z.object({
  todos: z
    .array(
      z.object({
        content: z.string().describe('task description'),
        status: z.enum(['pending', 'in_progress', 'completed']),
      }),
    )
    .describe('the full task list (replaces the previous one)'),
});

export const todoTool: ToolDef<typeof schema> = {
  name: 'todo_write',
  description: 'Replace the task list. Keep exactly one item in_progress while working.',
  schema,
  // No filesystem side effects — safe in every mode, parallel-safe.
  readOnly: true,
  async run(ctx, args) {
    const todos: TodoItem[] = [];
    let seenActive = false;
    let demoted = 0;
    for (const item of args.todos) {
      let status = item.status;
      if (status === 'in_progress') {
        if (seenActive) {
          status = 'pending';
          demoted++;
        }
        seenActive = true;
      }
      todos.push({ content: item.content, status });
    }

    ctx.setTodos?.(todos);

    const done = todos.filter((t) => t.status === 'completed').length;
    const active = todos.find((t) => t.status === 'in_progress');
    let summary = `Todos: ${done}/${todos.length} done`;
    if (active) summary += `; in progress: "${active.content}"`;
    if (demoted > 0) summary += ` (${demoted} extra in_progress demoted to pending — keep just one)`;
    return { content: summary };
  },
};
