/**
 * Neutral, provider-agnostic message model. Provider adapters translate these
 * to/from each wire format (OpenAI chat completions, Anthropic messages).
 */

export type StopReason =
  | 'stop'
  | 'tool_use'
  | 'length'
  | 'stop_sequence'
  | 'aborted'
  | 'refusal'
  | 'error';

export interface Usage {
  promptTokens?: number;
  completionTokens?: number;
  cacheReadTokens?: number;
}

export interface ToolCall {
  id: string;
  name: string;
  /** Parsed arguments ({} when parsing failed — see parseError). */
  args: Record<string, unknown>;
  /** Raw argument text as emitted by the model (sent back on the wire verbatim). */
  rawArgs: string;
  /** Set when the raw args could not be parsed even after repair. */
  parseError?: string;
}

export interface SystemMessage {
  role: 'system';
  content: string;
}

export interface UserMessage {
  role: 'user';
  content: string;
  meta?: {
    /** True for the synthetic post-compaction summary message. */
    compactSummary?: boolean;
    /** True for engine-generated messages (reminders, step-limit notices). */
    synthetic?: boolean;
    /** True for harness-injected repo orientation maps. */
    orientation?: boolean;
    /** True for /explore context packs. */
    contextPack?: boolean;
  };
}

export interface AssistantMessage {
  role: 'assistant';
  content: string;
  thinking?: string;
  toolCalls?: ToolCall[];
  stopReason?: StopReason;
  usage?: Usage;
  model?: string;
}

export interface ToolResultMessage {
  role: 'toolResult';
  toolCallId: string;
  toolName: string;
  content: string;
  isError?: boolean;
  meta?: {
    truncated?: boolean;
    artifactPath?: string;
    durationMs?: number;
    /** In-memory pruning replaced the original content (tier-a compaction). */
    pruned?: boolean;
  };
}

export type Message = SystemMessage | UserMessage | AssistantMessage | ToolResultMessage;

export interface TodoItem {
  content: string;
  status: 'pending' | 'in_progress' | 'completed';
}

export function userMessage(content: string, meta?: UserMessage['meta']): UserMessage {
  return meta ? { role: 'user', content, meta } : { role: 'user', content };
}

export function toolResultMessage(
  call: ToolCall,
  content: string,
  opts: { isError?: boolean; meta?: ToolResultMessage['meta'] } = {},
): ToolResultMessage {
  return {
    role: 'toolResult',
    toolCallId: call.id,
    toolName: call.name,
    content,
    ...(opts.isError ? { isError: true } : {}),
    ...(opts.meta ? { meta: opts.meta } : {}),
  };
}
