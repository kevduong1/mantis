import fs from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { isBinaryFile } from '../util/fsx.js';
import { pathSuggestion } from './suggest.js';
import { numberedLineWindow } from './truncate.js';
import { toolError, type ToolDef } from './types.js';

const MAX_FILE_BYTES = 50 * 1024 * 1024;

const schema = z.object({
  path: z.string().describe('file path'),
  offset: z.coerce.number().int().min(1).optional().describe('1-based start line'),
  limit: z.coerce.number().int().min(1).optional().describe('max lines'),
});

export const readTool: ToolDef<typeof schema> = {
  name: 'read',
  description: 'Read a file. Returns "lineNumber:content" lines.',
  schema,
  readOnly: true,
  async run(ctx, args, signal) {
    const abs = path.resolve(ctx.cwd, args.path);

    let st;
    try {
      st = await fs.stat(abs);
    } catch {
      const suggestion = await pathSuggestion(ctx, args.path, signal);
      return toolError(
        `File not found: ${args.path}.${suggestion || ' Check the path (try glob or grep to locate it).'}`,
      );
    }
    if (st.isDirectory()) {
      return toolError(`${args.path} is a directory — use glob to list files in it.`);
    }
    if (st.size > MAX_FILE_BYTES) {
      return toolError(`${args.path} is ${Math.round(st.size / 1024 / 1024)}MB (max 50MB).`);
    }
    if (st.size > 0 && (await isBinaryFile(abs))) {
      return toolError(`${args.path} is a binary file (${st.size} bytes).`);
    }

    const content = await fs.readFile(abs, 'utf8');
    await ctx.fileTracker.recordRead(abs);

    if (content === '') return { content: '(empty file)' };

    const lines = content.split('\n');
    // Drop the phantom empty line a trailing newline produces.
    if (lines[lines.length - 1] === '') lines.pop();

    const limit = args.limit ?? ctx.limits.readLines;
    const window = numberedLineWindow(lines, {
      offset: args.offset,
      limit,
      maxTokens: ctx.limits.maxToolResultTokens,
    });
    return { content: window.text, meta: window.truncated ? { truncated: true } : undefined };
  },
};
