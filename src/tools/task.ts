import { z } from 'zod';
import { toolError, type ToolDef } from './types.js';

const schema = z.object({
  description: z.string().describe('3-6 word task label'),
  prompt: z.string().describe('full instructions and the expected output'),
  agent: z
    .string()
    .optional()
    .describe('agent type: general (default) | explorer (read-only scout) | locator (find files) | code-reader (answer with citations)'),
});

export const taskTool: ToolDef<typeof schema> = {
  name: 'task',
  description: 'Delegate a task to a subagent with fresh context. Returns its final report.',
  schema,
  readOnly: false, // gates through permissions in ask mode (it can spawn mutating work)
  async run(ctx, args, _signal) {
    if (!ctx.runSubagent) return toolError('subagents are not available here');
    try {
      const report = await ctx.runSubagent({
        description: args.description,
        prompt: args.prompt,
        agent: args.agent,
        parentCallId: ctx.callId,
      });
      return { content: report };
    } catch (err) {
      return toolError(`subagent failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  },
};
