import type { z } from 'zod';
import type { FileTracker } from '../engine/file-tracker.js';
import type { TodoItem } from '../engine/messages.js';
import type { FileDiscoveryBackend } from './discovery/types.js';

export interface ToolLimits {
  /** Token budget for a single tool result (derived from the model's window). */
  maxToolResultTokens: number;
  /** Default max lines for read. */
  readLines: number;
}

export interface ToolContext {
  cwd: string;
  limits: ToolLimits;
  fileTracker: FileTracker;
  discovery?: FileDiscoveryBackend;
  /** Id of the tool call being executed (set per call by the loop). */
  callId?: string;
  /** Persist oversized output; returns the artifact path. */
  saveArtifact(prefix: string, content: string): Promise<string>;
  /** Live output streaming (bash). */
  onOutput?(chunk: string): void;
  /** Set by the engine for todo_write. */
  setTodos?(todos: TodoItem[]): void;
  /** Set by the engine for the task tool (subagent spawning). */
  runSubagent?(opts: {
    description: string;
    prompt: string;
    agent?: string;
    parentCallId?: string;
  }): Promise<string>;
  /** Set by the engine for exit_plan_mode. */
  submitPlan?(plan: string): Promise<string>;
}

export interface ToolOutput {
  content: string;
  isError?: boolean;
  meta?: {
    truncated?: boolean;
    artifactPath?: string;
  };
}

// biome-ignore lint/suspicious/noExplicitAny: variance — registry stores heterogeneous tools
export interface ToolDef<S extends z.ZodType = z.ZodType<any>> {
  name: string;
  description: string;
  schema: S;
  readOnly: boolean;
  run(ctx: ToolContext, args: z.infer<S>, signal: AbortSignal): Promise<ToolOutput>;
}

export function toolError(content: string): ToolOutput {
  return { content, isError: true };
}
