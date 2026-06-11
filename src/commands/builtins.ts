import { readAuth } from '../config/auth.js';
import type { PermissionMode } from '../engine/events.js';
import { estimateTokens } from '../util/tokens.js';
import type { Command } from './types.js';

/**
 * Built-in slash commands (phase 3 set — /resume, /compact, /plan, /agents
 * land with their subsystems). One file: each entry is small, data-like, and
 * reads top-to-bottom like a menu.
 */

const help: Command = {
  name: 'help',
  description: 'list available commands',
  run(api) {
    const lines = api
      .commands()
      .map(({ name, description }) => `/${name.padEnd(12)} ${description}`)
      .sort();
    lines.push('', 'keys: enter send · \\+enter newline · esc cancel turn · ctrl+c clear/quit · /exit quit');
    return { kind: 'message', text: lines.join('\n') };
  },
};

const model: Command = {
  name: 'model',
  description: 'show or switch the model (/model ollama/qwen2.5-coder:14b)',
  async run(api, args) {
    if (args === '') {
      const st = api.engineState();
      const configured = new Set<string>([api.config.defaultModel, ...Object.keys(api.config.models)]);
      configured.delete(st.model);
      const lines = [
        `current: ${st.model}`,
        ...(configured.size > 0 ? ['known:', ...[...configured].map((m) => `  ${m}`)] : []),
        'switch with /model <provider/model>',
      ];
      return { kind: 'message', text: lines.join('\n') };
    }
    await api.setModel(args);
    return { kind: 'message', text: `model switched to ${api.engineState().model}` };
  },
};

const mask = (key: string): string => `…${key.slice(-4)}`;

const models: Command = {
  name: 'models',
  description: 'list providers / save an API key (/models <provider> <key>)',
  async run(api, args) {
    const parts = args.split(/\s+/).filter((s) => s !== '');

    if (parts.length === 0) {
      const auth = await readAuth();
      const lines = Object.entries(api.config.providers).map(([id, entry]) => {
        const saved = auth[id];
        const status = saved
          ? `key: saved ${mask(saved)}`
          : entry.apiKey
            ? `key: config ${mask(entry.apiKey)}`
            : entry.apiKeyEnv && process.env[entry.apiKeyEnv]
              ? `key: env ${entry.apiKeyEnv}`
              : entry.apiKeyEnv
                ? `key: none (reads ${entry.apiKeyEnv})`
                : 'key: none';
        return `  ${id.padEnd(12)} ${entry.type.padEnd(13)} ${(entry.baseUrl ?? '').padEnd(36)} ${status}`;
      });
      lines.push(
        '',
        'save/overwrite a key:  /models <provider> <api-key>',
        'remove a saved key:    /models <provider> clear',
      );
      return { kind: 'message', text: lines.join('\n') };
    }

    if (!api.setApiKey) return { kind: 'message', level: 'warn', text: 'API key storage not available' };
    const provider = parts[0] as string;
    if (parts.length < 2) {
      return { kind: 'message', level: 'warn', text: 'usage: /models <provider> <api-key> (or "clear")' };
    }
    const key = parts.slice(1).join(' ');

    if (key === 'clear') {
      const { file } = await api.setApiKey(provider, null);
      return { kind: 'message', text: `removed saved key for ${provider} from ${file}` };
    }
    const { file, replaced } = await api.setApiKey(provider, key);
    return {
      kind: 'message',
      text: `saved API key ${mask(key)} for ${provider} in ${file}${replaced ? ' (overwrote previous key)' : ''}`,
    };
  },
};

const MODES: PermissionMode[] = ['plan', 'ask', 'auto', 'yolo'];

const permissions: Command = {
  name: 'permissions',
  aliases: ['mode'],
  description: 'show or set the permission mode (ask/auto/yolo/plan)',
  async run(api, args) {
    if (args === '') {
      const st = api.engineState();
      return {
        kind: 'message',
        text: [
          `mode: ${st.mode}`,
          '  ask  — read-only and safe commands run; mutations ask',
          '  auto — also auto-allows in-project writes and edits',
          '  yolo — never asks (careful)',
          '  plan — read-only investigation, then plan approval',
          'set with /permissions <mode>',
        ].join('\n'),
      };
    }
    const target = args.split(/\s+/)[0] as PermissionMode;
    if (!MODES.includes(target)) {
      return { kind: 'message', level: 'warn', text: `unknown mode "${args}" — one of: ${MODES.join(', ')}` };
    }
    await api.setMode(target);
    return { kind: 'message', text: `permission mode: ${target}` };
  },
};

const config: Command = {
  name: 'config',
  description: 'view config, or /config set <key> <value> [--global]',
  async run(api, args) {
    const parts = args.split(/\s+/).filter((s) => s !== '');
    if (parts[0] === 'set' && parts.length >= 3) {
      const global = parts.includes('--global');
      const keyPath = parts[1] as string;
      const value = parts
        .slice(2)
        .filter((p) => p !== '--global')
        .join(' ');
      const file = await api.setConfigValue(global ? 'global' : 'project', keyPath, value);
      return { kind: 'message', text: `set ${keyPath} = ${value} in ${file} (takes effect on restart)` };
    }
    const redacted = JSON.parse(JSON.stringify(api.config)) as Record<string, unknown>;
    const providers = redacted.providers as Record<string, { apiKey?: string }> | undefined;
    if (providers) {
      for (const p of Object.values(providers)) {
        if (p.apiKey) p.apiKey = '***';
      }
    }
    return { kind: 'message', text: JSON.stringify(redacted, null, 2) };
  },
};

const todos: Command = {
  name: 'todos',
  description: 'show the current task list',
  run(api) {
    const list = api.engineState().todos;
    if (list.length === 0) return { kind: 'message', text: 'no todos' };
    const glyph = { pending: '☐', in_progress: '◐', completed: '☑' } as const;
    return {
      kind: 'message',
      text: list.map((t) => `${glyph[t.status]} ${t.content}`).join('\n'),
    };
  },
};

const newSession: Command = {
  name: 'new',
  aliases: ['clear'],
  description: 'start a fresh session (current one stays on disk)',
  async run(api) {
    const { sessionId } = await api.newSession();
    return { kind: 'message', text: `new session ${sessionId}` };
  },
};

const sessions: Command = {
  name: 'sessions',
  description: 'list sessions for this project',
  async run(api) {
    const list = await api.listSessions();
    if (list.length === 0) return { kind: 'message', text: 'no sessions yet' };
    return { kind: 'session-list', sessions: list };
  },
};

const resume: Command = {
  name: 'resume',
  description: 'resume a session (/resume picks from a list)',
  async run(api, args) {
    if (!api.resumeSession) return { kind: 'message', level: 'warn', text: 'resume not available' };
    if (args === '') {
      const list = await api.listSessions();
      if (list.length === 0) return { kind: 'message', text: 'no sessions yet' };
      return { kind: 'session-list', sessions: list };
    }
    await api.resumeSession(args.split(/\s+/)[0] as string);
    return { kind: 'noop' };
  },
};

const plan: Command = {
  name: 'plan',
  description: 'enter plan mode (read-only investigation, then approval)',
  async run(api, args) {
    if (args === 'off') {
      await api.setMode('ask');
      return { kind: 'message', text: 'left plan mode (mode: ask)' };
    }
    await api.setMode('plan');
    return {
      kind: 'message',
      text: 'plan mode on — the agent can only read and search; it will submit a plan for approval',
    };
  },
};

const init: Command = {
  name: 'init',
  description: 'analyze the repo and generate a MANTIS.md project doc',
  run() {
    return {
      kind: 'prompt',
      text: `Inspect this repository (package/build files, directory layout, README) using read/glob/grep, then write a MANTIS.md file of at most 40 lines covering: what the project is, how to build/test/run it, the key directories and what lives in each, and any conventions an agent must follow when editing. Create the file with the write tool, then stop.`,
    };
  },
};

const context: Command = {
  name: 'context',
  description: 'show context usage',
  run(api) {
    const info = api.contextBreakdown?.();
    if (!info) return { kind: 'message', text: 'context accounting not available yet' };
    const pct = info.budgetTokens > 0 ? Math.round((info.usedTokens / info.budgetTokens) * 100) : 0;
    const lines = [
      `context: ~${info.usedTokens.toLocaleString()} of ${info.budgetTokens.toLocaleString()} usable tokens (${pct}%)`,
      ...info.sections.map(([label, tokens]) => `  ${label.padEnd(14)} ~${tokens.toLocaleString()}`),
    ];
    return { kind: 'message', text: lines.join('\n') };
  },
};

const agents: Command = {
  name: 'agents',
  description: 'show agent types, or /agents max <n> to set concurrency',
  run(api, args) {
    const info = api.agentInfo?.();
    if (!info) return { kind: 'message', text: 'subagents not available' };

    const parts = args.split(/\s+/).filter((s) => s !== '');
    if (parts[0] === 'max' && parts[1]) {
      const n = Number(parts[1]);
      if (!Number.isInteger(n) || n < 1 || n > 16) {
        return { kind: 'message', level: 'warn', text: 'usage: /agents max <1-16>' };
      }
      api.setAgentMaxConcurrency?.(n);
      return { kind: 'message', text: `max concurrent subagents: ${n}` };
    }
    const lines = [
      `max concurrent subagents: ${info.maxConcurrency} (/agents max <n> to change)`,
      'agent types:',
      ...info.defs.map((d) => `  ${d.name.padEnd(10)} ${d.description}`),
      'define your own in ~/.mantis/agents/<name>.md',
    ];
    return { kind: 'message', text: lines.join('\n') };
  },
};

const explore: Command = {
  name: 'explore',
  description: 'fan out explorer agents and inject their findings as context (/explore <question>)',
  async run(api, args) {
    if (!api.explore) return { kind: 'message', level: 'warn', text: 'explore not available' };
    if (args.trim() === '') return { kind: 'message', level: 'warn', text: 'usage: /explore <question>' };
    const { packTokens } = await api.explore(args);
    return {
      kind: 'message',
      text: `context pack ready (~${packTokens} tokens) — ask your question or say "go"`,
    };
  },
};

const compact: Command = {
  name: 'compact',
  description: 'summarize the conversation to free context (/compact [focus])',
  async run(api, args) {
    if (!api.compact) return { kind: 'message', level: 'warn', text: 'compaction not available' };
    await api.compact(args === '' ? undefined : args);
    const info = api.contextBreakdown?.();
    const pct = info && info.budgetTokens > 0 ? Math.round((info.usedTokens / info.budgetTokens) * 100) : null;
    return {
      kind: 'message',
      text: `compacted${pct !== null ? ` — context now ~${pct}%` : ''}`,
    };
  },
};

export const BUILTIN_COMMANDS: Command[] = [
  help,
  model,
  models,
  permissions,
  config,
  todos,
  newSession,
  sessions,
  resume,
  plan,
  init,
  agents,
  explore,
  context,
  compact,
];

/** Rough estimator used by the /context stub until the ledger lands. */
export function roughMessagesTokens(texts: string[]): number {
  return texts.reduce((acc, t) => acc + estimateTokens(t) + 8, 0);
}
