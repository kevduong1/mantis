import fs from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { findMatches, suggestClosest } from './edit-matcher.js';
import { pathSuggestion } from './suggest.js';
import { relativize } from './write.js';
import { toolError, type ToolDef } from './types.js';

const schema = z.object({
  path: z.string().describe('file path'),
  old_string: z.string().describe('exact text to replace (copy from the file, no line numbers)'),
  new_string: z.string().describe('replacement text'),
  replace_all: z.coerce.boolean().optional().describe('replace every occurrence'),
});

export const editTool: ToolDef<typeof schema> = {
  name: 'edit',
  description:
    'Replace text in a file (preferred). old_string must match the file exactly once (or set replace_all). Do not include line-number prefixes.',
  schema,
  readOnly: false,
  async run(ctx, args, signal) {
    const abs = path.resolve(ctx.cwd, args.path);
    const rel = relativize(ctx.cwd, abs);

    if (args.old_string === args.new_string) {
      return toolError('old_string and new_string are identical — nothing to change.');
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

    const cleanedOld = stripLineNumberPrefixes(args.old_string);
    let outcome = findMatches(content, args.old_string, args.new_string);
    let usedCleaned = false;
    if (outcome.strategy === 'none' && cleanedOld !== args.old_string) {
      outcome = findMatches(content, cleanedOld, stripLineNumberPrefixes(args.new_string));
      usedCleaned = outcome.strategy !== 'none';
    }

    if (outcome.strategy === 'none') {
      const suggestions = suggestClosest(content, args.old_string);
      let msg = `old_string not found in ${rel}.`;
      if (suggestions.length > 0) {
        msg += ` Closest region${suggestions.length > 1 ? 's' : ''}:\n${suggestions.join('\n---\n')}`;
      }
      msg += '\nRe-read the file and copy the text exactly.';
      return toolError(msg);
    }

    if (outcome.matches.length > 1 && !args.replace_all) {
      const lineNos = outcome.matches.slice(0, 2).map((m) => lineNumberAt(content, m.index));
      return toolError(
        `old_string matches ${outcome.matches.length} times in ${rel} (lines ${lineNos.join(', ')}${outcome.matches.length > 2 ? ', …' : ''}). Add surrounding lines to make it unique, or set replace_all=true.`,
      );
    }

    const toApply = args.replace_all ? outcome.matches : outcome.matches.slice(0, 1);
    // Apply from the end so earlier indices stay valid.
    let updated = content;
    for (const m of [...toApply].sort((a, b) => b.index - a.index)) {
      updated = updated.slice(0, m.index) + m.actualNew + updated.slice(m.index + m.actualOld.length);
    }

    await fs.writeFile(abs, updated, 'utf8');
    await ctx.fileTracker.recordWrite(abs);

    const first = toApply[0];
    const snippet = first ? contextSnippet(updated, first.index, first.actualNew) : '';
    const notes: string[] = [];
    if (outcome.strategy !== 'exact') notes.push(`matched with ${outcome.strategy} recovery`);
    if (usedCleaned) notes.push('stripped line-number prefixes from old_string');

    const noteText = notes.length > 0 ? ` (${notes.join('; ')})` : '';
    return {
      content: `Edited ${rel} (${toApply.length} replacement${toApply.length === 1 ? '' : 's'})${noteText}\n${snippet}`,
    };
  },
};

/** Strips leading "123:" / "123→" / "123|" prefixes models copy from read/grep output. */
export function stripLineNumberPrefixes(text: string): string {
  const lines = text.split('\n');
  const prefixed = lines.filter((l) => /^\s*\d+[:|→]/.test(l)).length;
  if (prefixed < Math.max(1, Math.ceil(lines.length * 0.8))) return text;
  return lines.map((l) => l.replace(/^\s*\d+[:|→]/, '')).join('\n');
}

function lineNumberAt(content: string, index: number): number {
  let line = 1;
  for (let i = 0; i < index && i < content.length; i++) {
    if (content[i] === '\n') line++;
  }
  return line;
}

/** ~8 numbered lines around the change so the model can self-verify cheaply. */
function contextSnippet(content: string, changeIndex: number, inserted: string): string {
  const lines = content.split('\n');
  const changeLine = lineNumberAt(content, changeIndex);
  const insertedLines = inserted === '' ? 0 : inserted.split('\n').length;
  const start = Math.max(1, changeLine - 2);
  const end = Math.min(lines.length, changeLine + Math.min(insertedLines, 4) + 1);
  const out: string[] = [];
  for (let n = start; n <= end; n++) {
    out.push(`${n}:${lines[n - 1] ?? ''}`);
  }
  return out.join('\n');
}
