import path from 'node:path';
import { z } from 'zod';
import { estimateTokens } from '../util/tokens.js';
import { capLine } from './truncate.js';
import { toolError, type ToolDef } from './types.js';

const HARD_LINE_CAP = 2000;

const schema = z.object({
  pattern: z.string().describe('regex pattern'),
  path: z.string().optional().describe('dir or file (default: cwd)'),
  glob: z.string().optional().describe('file filter e.g. *.ts'),
  mode: z.enum(['content', 'files', 'count']).optional().describe('default content'),
  context: z.coerce.number().int().min(0).max(10).optional().describe('lines around matches'),
  ignore_case: z.coerce.boolean().optional(),
  head_limit: z.coerce.number().int().min(1).optional().describe('max output lines'),
});

export const grepTool: ToolDef<typeof schema> = {
  name: 'grep',
  description: 'Search file contents with a regex. Returns path:line:text matches.',
  schema,
  readOnly: true,
  async run(ctx, args, signal) {
    if (!ctx.discovery) return toolError('search backend unavailable');
    const mode = args.mode ?? 'content';
    const searchPath = path.resolve(ctx.cwd, args.path ?? '.');

    let result;
    try {
      result = await ctx.discovery.grep(
        {
          pattern: args.pattern,
          path: searchPath,
          glob: args.glob,
          mode,
          contextLines: args.context,
          ignoreCase: args.ignore_case,
          maxLines: HARD_LINE_CAP,
        },
        signal,
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return toolError(`grep failed: ${msg}. Escape special characters or simplify the pattern.`);
    }

    if (result.lines.length === 0) {
      return { content: `No matches for "${args.pattern}".` };
    }

    const headLimit = args.head_limit ?? (mode === 'content' ? 40 : 100);
    const total = result.clipped ? `${result.lines.length}+` : String(result.lines.length);

    const shown: string[] = [];
    let tokens = 0;
    const tokenBudget = ctx.limits.maxToolResultTokens;
    for (const raw of result.lines.slice(0, headLimit)) {
      const line = capLine(relativizeLine(raw, ctx.cwd), 300);
      const cost = estimateTokens(line) + 1;
      if (tokens + cost > tokenBudget && shown.length > 0) break;
      shown.push(line);
      tokens += cost;
    }

    let text = shown.join('\n');
    if (shown.length < result.lines.length || result.clipped) {
      text += `\n[${shown.length} of ${total} ${mode === 'content' ? 'matching lines' : 'results'} — refine the pattern or raise head_limit]`;
    }
    return { content: text, meta: shown.length < result.lines.length ? { truncated: true } : undefined };
  },
};

/** rg prints absolute paths when given an absolute search path — relativize. */
function relativizeLine(line: string, cwd: string): string {
  if (line.startsWith(cwd + path.sep)) return line.slice(cwd.length + 1);
  return line;
}
