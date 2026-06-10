import { z } from 'zod';
import { toolError, type ToolDef } from './types.js';

const schema = z.object({
  plan: z.string().describe('the full implementation plan as markdown'),
});

/**
 * Registered always, exposed only while in plan mode (the registry filters).
 * The engine's submitPlan handles persistence + the approval dialog.
 */
export const exitPlanModeTool: ToolDef<typeof schema> = {
  name: 'exit_plan_mode',
  description: 'Submit your plan for approval when you are done planning.',
  schema,
  readOnly: true,
  async run(ctx, args) {
    if (!ctx.submitPlan) return toolError('plan mode is not active');
    if (args.plan.trim().length < 40) {
      return toolError('The plan is too short. Write the full plan (goals, files to change, steps) and call exit_plan_mode again.');
    }
    const verdict = await ctx.submitPlan(args.plan);
    return { content: verdict };
  },
};
