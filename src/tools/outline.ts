import fs from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { estimateTokens } from '../util/tokens.js';
import { isBinaryFile } from '../util/fsx.js';
import { extractOutline } from './discovery/outline.js';
import { pathSuggestion } from './suggest.js';
import { capLine } from './truncate.js';
import { toolError, type ToolDef } from './types.js';

const MAX_FILE_BYTES = 10 * 1024 * 1024;

const schema = z.object({
  path: z.string().describe('file path'),
});

export const outlineTool: ToolDef<typeof schema> = {
  name: 'outline',
  description:
    'Show a file\'s structure: line-numbered signatures of functions, classes, types. Much cheaper than read; use read with offset/limit to view a body.',
  schema,
  readOnly: true,
  async run(ctx, args, signal) {
    const abs = path.resolve(ctx.cwd, args.path);

    let st;
    try {
      st = await fs.stat(abs);
    } catch {
      const suggestion = await pathSuggestion(ctx, args.path, signal);
      return toolError(`File not found: ${args.path}.${suggestion}`);
    }
    if (st.isDirectory()) return toolError(`${args.path} is a directory — use glob to list files in it.`);
    if (st.size > MAX_FILE_BYTES) return toolError(`${args.path} is too large to outline — use read with offset/limit.`);
    if (st.size > 0 && (await isBinaryFile(abs))) return toolError(`${args.path} is a binary file.`);

    const ext = path.extname(abs);
    const content = await fs.readFile(abs, 'utf8');
    // Deliberately no fileTracker.recordRead: an outline must not satisfy
    // edit's read-before-edit freshness gate.
    const entries = extractOutline(content, ext);
    if (entries === null) {
      return toolError(`no outline support for ${ext === '' ? 'files without an extension' : ext} — use read`);
    }

    const totalLines = content.split('\n').length;
    if (entries.length === 0) {
      return { content: `no symbols found in ${args.path} (${totalLines} lines) — use read` };
    }

    const out: string[] = [];
    let tokens = 0;
    for (const entry of entries) {
      const line = `${entry.line}:${capLine(entry.text, 200)}  [${entry.span} line${entry.span === 1 ? '' : 's'}]`;
      const cost = estimateTokens(line) + 1;
      if (tokens + cost > ctx.limits.maxToolResultTokens && out.length > 0) {
        out.push(`[first ${out.length} of ${entries.length} symbols — read specific ranges for the rest]`);
        return { content: out.join('\n'), meta: { truncated: true } };
      }
      out.push(line);
      tokens += cost;
    }
    out.push(
      `[outline of ${args.path} — ${entries.length} symbols, ${totalLines} lines total. read with offset=<line> limit=<lines> to view a body]`,
    );
    return { content: out.join('\n') };
  },
};
