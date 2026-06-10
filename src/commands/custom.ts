import fs from 'node:fs/promises';
import path from 'node:path';
import { commandsDirs } from '../session/paths.js';
import type { Command } from './types.js';

/**
 * User-defined prompt commands: ~/.mantis/commands/*.md and
 * ./.mantis/commands/*.md (project wins on name conflicts).
 *
 *   ---
 *   description: review the current diff
 *   ---
 *   Review the changes in git diff. $ARGUMENTS
 *
 * $ARGUMENTS = full arg string; $1..$9 = whitespace-split positional args.
 */
export async function loadCustomCommands(cwd: string): Promise<Command[]> {
  const byName = new Map<string, Command>();

  for (const dir of commandsDirs(cwd)) {
    let files: string[];
    try {
      files = (await fs.readdir(dir)).filter((f) => f.endsWith('.md'));
    } catch {
      continue;
    }
    for (const file of files) {
      try {
        const raw = await fs.readFile(path.join(dir, file), 'utf8');
        const { frontmatter, body } = parseFrontmatter(raw);
        const name = path
          .basename(file, '.md')
          .toLowerCase()
          .replace(/[^a-z0-9_-]/g, '-');
        if (name === '') continue;
        byName.set(name, {
          name,
          description: frontmatter.description ?? `custom command (${file})`,
          run: (_api, args) => ({ kind: 'prompt', text: substituteArgs(body, args) }),
        });
      } catch {
        // unreadable command file — skip
      }
    }
  }
  return [...byName.values()];
}

/** Minimal `key: value` frontmatter between --- fences. */
export function parseFrontmatter(raw: string): { frontmatter: Record<string, string>; body: string } {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(raw);
  if (!m) return { frontmatter: {}, body: raw.trim() };
  const frontmatter: Record<string, string> = {};
  for (const line of (m[1] as string).split('\n')) {
    const kv = /^([A-Za-z][A-Za-z0-9_-]*):\s*(.*)$/.exec(line.trim());
    if (kv) frontmatter[(kv[1] as string).toLowerCase()] = (kv[2] as string).trim();
  }
  return { frontmatter, body: (m[2] as string).trim() };
}

export function substituteArgs(body: string, args: string): string {
  const positional = args.split(/\s+/).filter((s) => s !== '');
  let out = body.replace(/\$ARGUMENTS/g, args);
  out = out.replace(/\$([1-9])/g, (_, n: string) => positional[Number(n) - 1] ?? '');
  return out;
}
