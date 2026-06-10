import type { Message } from '../engine/messages.js';
import { parseSSE } from './sse.js';
import {
  ProviderError,
  type ChatRequest,
  type ProviderAdapter,
  type ProviderEvent,
} from './types.js';

export interface AnthropicOptions {
  id: string;
  baseUrl?: string;
  apiKey?: string;
  headers?: Record<string, string>;
}

type AnthropicContentBlock =
  | { type: 'text'; text: string }
  | { type: 'tool_use'; id: string; name: string; input: Record<string, unknown> }
  | { type: 'tool_result'; tool_use_id: string; content: string; is_error?: boolean };

interface AnthropicMessage {
  role: 'user' | 'assistant';
  content: AnthropicContentBlock[];
}

/** Native Anthropic /v1/messages streaming adapter. */
export class AnthropicAdapter implements ProviderAdapter {
  readonly id: string;
  private baseUrl: string;

  constructor(private opts: AnthropicOptions) {
    this.id = opts.id;
    this.baseUrl = (opts.baseUrl ?? 'https://api.anthropic.com').replace(/\/$/, '');
  }

  async *stream(req: ChatRequest, signal: AbortSignal): AsyncGenerator<ProviderEvent> {
    const body: Record<string, unknown> = {
      model: req.model,
      max_tokens: req.maxTokens,
      stream: true,
      messages: toAnthropicMessages(req.messages),
    };
    if (req.system) body.system = req.system;
    if (req.temperature !== undefined) body.temperature = req.temperature;
    if (req.stopSequences?.length) body.stop_sequences = req.stopSequences;
    if (req.tools?.length) {
      body.tools = req.tools.map((t) => ({
        name: t.name,
        description: t.description,
        input_schema: t.parameters,
      }));
      if (req.parallelToolCalls === false) {
        body.tool_choice = { type: 'auto', disable_parallel_tool_use: true };
      }
    }

    const headers: Record<string, string> = {
      'content-type': 'application/json',
      'anthropic-version': '2023-06-01',
      ...this.opts.headers,
    };
    if (this.opts.apiKey) headers['x-api-key'] = this.opts.apiKey;

    const url = `${this.baseUrl}/v1/messages`;
    let res: Response;
    try {
      res = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body), signal });
    } catch (err) {
      if (err instanceof Error) (err as Error & { requestUrl?: string }).requestUrl = url;
      throw err;
    }
    if (!res.ok || !res.body) {
      const text = await res.text().catch(() => '');
      const retryAfter = res.headers.get('retry-after');
      throw new ProviderError(formatError(res.status, text), {
        status: res.status,
        retryable: res.status === 429 || res.status === 529 || res.status >= 500,
        retryAfterMs: retryAfter ? Number(retryAfter) * 1000 : undefined,
      });
    }

    let stopReason: 'stop' | 'tool_use' | 'length' | 'stop_sequence' | 'refusal' = 'stop';
    let promptTokens: number | undefined;
    let completionTokens: number | undefined;
    let cacheReadTokens: number | undefined;
    /** Anthropic content-block index → block type (to route deltas). */
    const blockTypes = new Map<number, 'text' | 'thinking' | 'tool_use'>();

    for await (const ev of parseSSE(res.body)) {
      let data: AnthropicStreamEvent;
      try {
        data = JSON.parse(ev.data) as AnthropicStreamEvent;
      } catch {
        continue;
      }
      switch (data.type) {
        case 'message_start':
          promptTokens = data.message?.usage?.input_tokens;
          cacheReadTokens = data.message?.usage?.cache_read_input_tokens;
          break;
        case 'content_block_start': {
          const block = data.content_block;
          const index = data.index ?? 0;
          if (block?.type === 'tool_use') {
            blockTypes.set(index, 'tool_use');
            yield { type: 'tool-call-start', index, id: block.id, name: block.name ?? '' };
          } else if (block?.type === 'thinking') {
            blockTypes.set(index, 'thinking');
          } else {
            blockTypes.set(index, 'text');
          }
          break;
        }
        case 'content_block_delta': {
          const index = data.index ?? 0;
          const delta = data.delta;
          if (!delta) break;
          if (delta.type === 'text_delta' && delta.text) {
            yield { type: 'text', delta: delta.text };
          } else if (delta.type === 'thinking_delta' && delta.thinking) {
            yield { type: 'thinking', delta: delta.thinking };
          } else if (delta.type === 'input_json_delta' && delta.partial_json !== undefined) {
            yield { type: 'tool-call-delta', index, argsDelta: delta.partial_json };
          }
          break;
        }
        case 'message_delta':
          if (data.delta?.stop_reason) {
            stopReason = mapStopReason(data.delta.stop_reason);
          }
          if (data.usage?.output_tokens !== undefined) {
            completionTokens = data.usage.output_tokens;
          }
          break;
        case 'error':
          throw new ProviderError(data.error?.message ?? 'stream error', {
            retryable: data.error?.type === 'overloaded_error',
          });
        case 'message_stop':
        case 'content_block_stop':
        case 'ping':
          break;
      }
    }

    yield {
      type: 'done',
      stopReason,
      usage: { promptTokens, completionTokens, cacheReadTokens },
    };
  }
}

function mapStopReason(reason: string): 'stop' | 'tool_use' | 'length' | 'stop_sequence' | 'refusal' {
  switch (reason) {
    case 'tool_use':
      return 'tool_use';
    case 'max_tokens':
      return 'length';
    case 'stop_sequence':
      return 'stop_sequence';
    case 'refusal':
      return 'refusal';
    default:
      return 'stop';
  }
}

/**
 * Neutral → Anthropic messages: tool results become user-role tool_result
 * blocks; consecutive same-role messages merge (the API requires alternation).
 */
export function toAnthropicMessages(messages: Message[]): AnthropicMessage[] {
  const out: AnthropicMessage[] = [];

  const push = (role: 'user' | 'assistant', blocks: AnthropicContentBlock[]): void => {
    if (blocks.length === 0) return;
    const last = out[out.length - 1];
    if (last && last.role === role) {
      last.content.push(...blocks);
    } else {
      out.push({ role, content: blocks });
    }
  };

  for (const m of messages) {
    switch (m.role) {
      case 'system':
        // mid-conversation system text becomes a tagged user block
        push('user', [{ type: 'text', text: `[system]\n${m.content}` }]);
        break;
      case 'user':
        push('user', [{ type: 'text', text: m.content }]);
        break;
      case 'assistant': {
        const blocks: AnthropicContentBlock[] = [];
        if (m.content) blocks.push({ type: 'text', text: m.content });
        for (const call of m.toolCalls ?? []) {
          blocks.push({ type: 'tool_use', id: call.id, name: call.name, input: call.args });
        }
        // an aborted assistant turn can be entirely empty — drop it
        if (blocks.length > 0) push('assistant', blocks);
        break;
      }
      case 'toolResult':
        push('user', [
          {
            type: 'tool_result',
            tool_use_id: m.toolCallId,
            content: m.content,
            ...(m.isError ? { is_error: true } : {}),
          },
        ]);
        break;
    }
  }
  return out;
}

interface AnthropicStreamEvent {
  type: string;
  index?: number;
  message?: { usage?: { input_tokens?: number; cache_read_input_tokens?: number } };
  content_block?: { type: string; id?: string; name?: string };
  delta?: {
    type?: string;
    text?: string;
    thinking?: string;
    partial_json?: string;
    stop_reason?: string;
  };
  usage?: { output_tokens?: number };
  error?: { type?: string; message?: string };
}

function formatError(status: number, body: string): string {
  let detail = body.slice(0, 300);
  try {
    const parsed = JSON.parse(body) as { error?: { message?: string } };
    if (parsed.error?.message) detail = parsed.error.message;
  } catch {
    // keep raw
  }
  return `HTTP ${status}: ${detail || 'request failed'}`;
}
