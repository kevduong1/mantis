import type { Message, StopReason, Usage } from '../engine/messages.js';

/** JSON-Schema tool definition as sent on the wire. */
export interface WireTool {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface ChatRequest {
  model: string;
  system: string;
  messages: Message[];
  tools?: WireTool[];
  maxTokens: number;
  temperature?: number;
  stopSequences?: string[];
  /** When false, ask the server to emit at most one tool call per step. */
  parallelToolCalls?: boolean;
}

export type ProviderEvent =
  | { type: 'text'; delta: string }
  | { type: 'thinking'; delta: string }
  | { type: 'tool-call-start'; index: number; id?: string; name: string }
  | { type: 'tool-call-delta'; index: number; argsDelta: string }
  | { type: 'done'; stopReason: StopReason; usage: Usage }
  | { type: 'error'; code: string; message: string; retryable: boolean };

export interface ProviderAdapter {
  readonly id: string;
  stream(req: ChatRequest, signal: AbortSignal): AsyncIterable<ProviderEvent>;
}

export interface ProviderQuirks {
  /** Server rejects role:"system" — fold system text into the first user message. */
  noSystemRole?: boolean;
  /** Server 400s on stream_options:{include_usage:true}. */
  noStreamUsage?: boolean;
}

export class ProviderError extends Error {
  constructor(
    message: string,
    readonly opts: {
      status?: number;
      code?: string;
      retryable?: boolean;
      retryAfterMs?: number;
    } = {},
  ) {
    super(message);
    this.name = 'ProviderError';
  }

  get status(): number | undefined {
    return this.opts.status;
  }
  get code(): string {
    return this.opts.code ?? (this.opts.status ? `http_${this.opts.status}` : 'provider_error');
  }
  get retryable(): boolean {
    return this.opts.retryable ?? false;
  }
  get retryAfterMs(): number | undefined {
    return this.opts.retryAfterMs;
  }
}
