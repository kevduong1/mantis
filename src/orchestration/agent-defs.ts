import fs from 'node:fs/promises';
import path from 'node:path';
import { parseFrontmatter } from '../commands/custom.js';
import { agentsDirs } from '../session/paths.js';

export interface AgentDef {
  name: string;
  description: string;
  /** Tool names this agent may use (undefined = all except task/exit_plan_mode). */
  tools?: string[];
  /** Model ref override (lets a small orchestrator dispatch to another model). */
  model?: string;
  /** Token cap for the final report returned to the parent (default 4000). */
  resultCap?: number;
  /** Agent-type system prompt body. */
  body: string;
}

export const BUILTIN_AGENTS: AgentDef[] = [
  {
    name: 'general',
    description: 'general-purpose worker with the full tool set',
    body: 'Complete the task thoroughly. Verify changes you make.',
  },
  {
    name: 'explorer',
    description: 'read-only scout for searching and summarizing code',
    tools: ['read', 'grep', 'glob', 'outline'],
    body: 'You can only read and search — never try to modify anything. Find what was asked and report file paths, line numbers, and the relevant snippets.',
  },
  {
    name: 'locator',
    description: 'finds WHERE things are — returns file paths with one-line reasons',
    tools: ['grep', 'glob', 'outline'],
    resultCap: 1000,
    body: `Locate the files relevant to the request using grep/glob/outline only.
Reply with ONLY lines in this exact format, most relevant first, max 10 lines:
path/to/file.ts:LINE — short reason
Example:
src/tools/truncate.ts:15 — defines the per-result token budget
No other prose. If nothing matches, reply: NO MATCHES — <what you tried>.`,
  },
  {
    name: 'code-reader',
    description: 'answers a question about specific code with cited evidence',
    tools: ['read', 'grep', 'glob', 'outline'],
    resultCap: 2500,
    body: `Answer the question using file evidence. Reply in exactly this format:
ANSWER: 2-4 sentences.
EVIDENCE:
- path:line-range — quoted snippet (max 3 lines each, max 5 bullets)
UNVERIFIED: anything you could not confirm (omit this section if none).`,
  },
];

/**
 * Agent types: built-ins + ~/.mantis/agents/*.md + ./.mantis/agents/*.md
 * (project wins). Frontmatter: description, tools (comma-sep), model, result_cap.
 */
export async function loadAgentDefs(cwd: string): Promise<Map<string, AgentDef>> {
  const defs = new Map<string, AgentDef>();
  for (const def of BUILTIN_AGENTS) defs.set(def.name, def);

  for (const dir of agentsDirs(cwd)) {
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
        const resultCap = Number(frontmatter.result_cap);
        defs.set(name, {
          name,
          description: frontmatter.description ?? `custom agent (${file})`,
          tools: frontmatter.tools
            ? frontmatter.tools.split(',').map((t) => t.trim()).filter((t) => t !== '')
            : undefined,
          model: frontmatter.model,
          resultCap: Number.isFinite(resultCap) && resultCap > 0 ? resultCap : undefined,
          body,
        });
      } catch {
        // unreadable agent file — skip
      }
    }
  }
  return defs;
}
