import type { MantisConfig } from '../config/schema.js';
import type { CommandResult, PermissionMode, SessionSummary } from '../engine/events.js';
import type { TodoItem } from '../engine/messages.js';

/** Narrow engine facade commands run against (avoids engine↔commands cycle). */
export interface CommandApi {
  cwd: string;
  config: MantisConfig;
  engineState(): {
    sessionId: string;
    model: string;
    mode: PermissionMode;
    todos: TodoItem[];
    title?: string;
  };
  setMode(mode: PermissionMode): Promise<void>;
  setModel(ref: string): Promise<void>;
  newSession(): Promise<{ sessionId: string }>;
  listSessions(): Promise<SessionSummary[]>;
  /** Wired in a later phase. */
  resumeSession?(id: string): Promise<void>;
  compact?(instructions?: string): Promise<void>;
  /** Harness-driven explorer fan-out; resolves with the injected pack size. */
  explore?(question: string): Promise<{ packTokens: number }>;
  contextBreakdown?(): { usedTokens: number; budgetTokens: number; sections: Array<[string, number]> };
  setAgentMaxConcurrency?(n: number): void;
  agentInfo?(): { maxConcurrency: number; defs: Array<{ name: string; description: string }> };
  setConfigValue(scope: 'global' | 'project', key: string, value: string): Promise<string>;
  /** Save (or clear, with null) a provider API key in ~/.mantis/auth.json. */
  setApiKey?(provider: string, key: string | null): Promise<{ file: string; replaced: boolean }>;
  /** All registered commands (for /help and autocomplete). */
  commands(): Array<{ name: string; description: string }>;
}

export interface Command {
  name: string;
  aliases?: string[];
  description: string;
  run(api: CommandApi, args: string): Promise<CommandResult> | CommandResult;
}

export type { CommandResult };
