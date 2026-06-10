import fs from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { pathSuggestion } from './suggest.js';
import { relativize } from './write.js';
import { toolError, type ToolDef, type ToolOutput } from './types.js';

const ANCHOR_COMPARE_CHARS = 80;

const schema = z.object({
  path: z.string().describe('file path'),
  start_line: z.coerce.number().int().min(1).describe('first line to replace (1-based, from read output)'),
  end_line: z.coerce.number().int().min(1).describe('last line to replace (inclusive)'),
  new_text: z.string().describe('replacement text ("" deletes the lines; no line-number prefixes)'),
  anchor: z
    .string()
    .optional()
    .describe('expected current text of start_line (verifies numbers have not drifted)'),
});

export const editLinesTool: ToolDef<typeof schema> = {
  name: 'edit_lines',
  description:
    'Replace a line range in a file. Use when edit cannot match the exact text; line numbers come from read output. Pass anchor (the current text of start_line) to guard against drift.',
  schema,
  readOnly: false,
  async run(ctx, args, signal) {
    const abs = path.resolve(ctx.cwd, args.path);
    const rel = relativize(ctx.cwd, abs);

    if (args.end_line < args.start_line) {
      return toolError('end_line must be >= start_line.');
    }

    let content: string;
    try {
      content = await fs.readFile(abs, 'utf8');
    } catch {
      const suggestion = await pathSuggestion(ctx, args.path, signal);
      return toolError(`File not found: ${args.path}.${suggestion}`);
    }

    const freshness = await ctx.fileTracker.freshness(abs);
    if (freshness === 'untracked') {
      return toolError(`Read ${args.path} first, then edit it.`);
    }
    if (freshness === 'stale') {
      return toolError(`${args.path} changed on disk since you read it. Read it again before editing.`);
    }

    const hadTrailingNewline = content.endsWith('\n');
    const lines = content.split('\n');
    if (hadTrailingNewline) lines.pop();

    if (args.start_line > lines.length) {
      return toolError(`start_line ${args.start_line} is past the end — ${rel} has ${lines.length} lines.`);
    }
    const endLine = Math.min(args.end_line, lines.length);

    // Anchor check: REQUIRED once the agent has written this file (its own
    // earlier edits shift line numbers and the mtime guard can't catch that).
    if (args.anchor === undefined && ctx.fileTracker.wasWritten(abs)) {
      return toolError(
        `${rel} was already modified this session — line numbers may have drifted. Pass anchor (the current text of line ${args.start_line}) to confirm, or re-read the file.`,
      );
    }
    if (args.anchor !== undefined) {
      const expected = normalizeAnchor(args.anchor);
      const actual = normalizeAnchor(lines[args.start_line - 1] ?? '');
      if (expected !== actual) {
        return toolError(
          `anchor mismatch at ${rel}:${args.start_line} — the file has shifted.\n${window(lines, args.start_line)}\nRe-anchor with the correct start_line (and matching anchor).`,
        );
      }
    }

    const newLines = args.new_text === '' ? [] : args.new_text.split('\n');
    lines.splice(args.start_line - 1, endLine - args.start_line + 1, ...newLines);
    const updated = lines.join('\n') + (hadTrailingNewline ? '\n' : '');
    await fs.writeFile(abs, updated, 'utf8');
    await ctx.fileTracker.recordWrite(abs);

    const replaced = endLine - args.start_line + 1;
    return {
      content: `Edited ${rel} (replaced ${replaced} line${replaced === 1 ? '' : 's'} with ${newLines.length})\n${window(lines, args.start_line, Math.max(newLines.length, 1))}`,
    } satisfies ToolOutput;
  },
};

/** Whitespace-insensitive prefix comparison — models paraphrase indentation. */
function normalizeAnchor(s: string): string {
  return s.replace(/\s+/g, ' ').trim().slice(0, ANCHOR_COMPARE_CHARS);
}

/** Numbered ±context window around a line so the model can re-anchor in one step. */
function window(lines: string[], line: number, span = 1): string {
  const start = Math.max(1, line - 5);
  const end = Math.min(lines.length, line + span + 4);
  const out: string[] = [];
  for (let n = start; n <= end; n++) {
    out.push(`${n}:${lines[n - 1] ?? ''}`);
  }
  return out.join('\n');
}
