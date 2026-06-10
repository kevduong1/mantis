import type { PermissionMode } from '../engine/events.js';
import type { ModelProfile } from '../providers/profiles.js';
import { buildCorePrompt, planModeAddendum, SUBAGENT_CORE_PROMPT } from './core.js';
import { buildEnvBlock } from './env.js';
import { loadProjectDoc } from './project-doc.js';

export interface SystemPromptOptions {
  cwd: string;
  modelRef: string;
  profile: ModelProfile;
  mode: PermissionMode;
  /** Names of tools actually exposed to this model (tunes the core prompt). */
  toolNames?: string[];
  /** Subagents get the smaller core + their agent-type body. */
  subagent?: { body: string };
}

/**
 * Assembly order (stable → volatile): core → env → project doc → profile
 * hints → mode addendum.
 */
export async function buildSystemPrompt(opts: SystemPromptOptions): Promise<string> {
  const parts: string[] = [];

  if (opts.subagent) {
    parts.push(SUBAGENT_CORE_PROMPT);
    if (opts.subagent.body.trim()) parts.push(opts.subagent.body.trim());
  } else {
    parts.push(buildCorePrompt({ toolNames: opts.toolNames ?? [] }));
  }

  parts.push(await buildEnvBlock(opts.cwd, opts.modelRef));

  if (!opts.subagent) {
    const doc = await loadProjectDoc(opts.cwd);
    if (doc) parts.push(`Project notes (${doc.name}):\n${doc.content}`);
  }

  if (opts.profile.promptHints?.length) {
    parts.push(opts.profile.promptHints.join('\n'));
  }

  if (opts.mode === 'plan') {
    const names = opts.toolNames ?? [];
    parts.push(planModeAddendum({ hasTask: names.includes('task'), hasOutline: names.includes('outline') }));
  }

  return parts.join('\n\n');
}
