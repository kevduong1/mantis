import fs from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { ensureDir } from '../util/fsx.js';
import { toolError, type ToolDef } from './types.js';

const schema = z.object({
  path: z.string().describe('file path'),
  content: z.string().describe('full file content'),
});

export const writeTool: ToolDef<typeof schema> = {
  name: 'write',
  description: 'Create or overwrite a file.',
  schema,
  readOnly: false,
  async run(ctx, args) {
    const abs = path.resolve(ctx.cwd, args.path);

    const freshness = await ctx.fileTracker.freshness(abs);
    if (freshness === 'untracked') {
      try {
        await fs.access(abs);
        return toolError(`${args.path} already exists. Read it first, then write or edit it.`);
      } catch {
        // new file — fine
      }
    } else if (freshness === 'stale') {
      return toolError(`${args.path} changed on disk since you read it. Read it again before writing.`);
    }

    await ensureDir(path.dirname(abs));
    await fs.writeFile(abs, args.content, 'utf8');
    await ctx.fileTracker.recordWrite(abs);

    const lineCount = args.content === '' ? 0 : args.content.split('\n').length;
    return { content: `Wrote ${lineCount} lines to ${relativize(ctx.cwd, abs)}` };
  },
};

export function relativize(cwd: string, abs: string): string {
  const rel = path.relative(cwd, abs);
  return rel.startsWith('..') ? abs : rel || '.';
}
