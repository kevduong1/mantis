import path from 'node:path';
import { z } from 'zod';
import { toolError, type ToolDef } from './types.js';

const MAX_RESULTS = 100;

const schema = z.object({
  pattern: z.string().describe('glob e.g. src/**/*.ts'),
  path: z.string().optional().describe('base dir (default: cwd)'),
});

export const globTool: ToolDef<typeof schema> = {
  name: 'glob',
  description: 'Find files by glob pattern, newest first.',
  schema,
  readOnly: true,
  async run(ctx, args, signal) {
    if (!ctx.discovery) return toolError('search backend unavailable');
    const base = path.resolve(ctx.cwd, args.path ?? '.');

    let result;
    try {
      result = await ctx.discovery.glob({ pattern: args.pattern, path: base, maxResults: MAX_RESULTS }, signal);
    } catch (err) {
      return toolError(`glob failed: ${err instanceof Error ? err.message : String(err)}`);
    }

    if (result.paths.length === 0) {
      return { content: `No files match "${args.pattern}".` };
    }
    let text = result.paths.join('\n');
    if (result.clipped) {
      text += `\n[first ${MAX_RESULTS} shown — narrow the pattern]`;
    }
    return { content: text };
  },
};
