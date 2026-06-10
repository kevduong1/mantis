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
    tools: ['read', 'grep', 'glob'],
    body: 'You can only read and search — never try to modify anything. Find what was asked and report file paths, line numbers, and the relevant snippets.',
  },
];

/**
 * Agent types: built-ins + ~/.mantis/agents/*.md + ./.mantis/agents/*.md
 * (project wins). Frontmatter: description, tools (comma-sep), model.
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
        defs.set(name, {
          name,
          description: frontmatter.description ?? `custom agent (${file})`,
          tools: frontmatter.tools
            ? frontmatter.tools.split(',').map((t) => t.trim()).filter((t) => t !== '')
            : undefined,
          model: frontmatter.model,
          body,
        });
      } catch {
        // unreadable agent file — skip
      }
    }
  }
  return defs;
}
