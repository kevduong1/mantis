import type { Message } from '../engine/messages.js';
import { parseSSE } from './sse.js';
import {
  ProviderError,
  type ChatRequest,
  type ProviderAdapter,
  type ProviderEvent,
  type ProviderQuirks,
} from './types.js';

export interface OpenAICompatOptions {
  id: string;
  baseUrl: string;
  apiKey?: string;
  quirks?: ProviderQuirks;
  headers?: Record<string, string>;
}

interface WireMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | null;
  tool_calls?: Array<{ id: string; type: 'function'; function: { name: string; arguments: string } }>;
  tool_call_id?: string;
}

/**
 * Adapter for the OpenAI chat-completions protocol — the lingua franca of
 * local servers (Ollama, LM Studio, llama.cpp, vLLM) plus OpenRouter/OpenAI.
 */
export class OpenAICompatAdapter implements ProviderAdapter {
  readonly id: string;

  constructor(private opts: OpenAICompatOptions) {
    this.id = opts.id;
  }

  async *stream(req: ChatRequest, signal: AbortSignal): AsyncGenerator<ProviderEvent> {
    const body: Record<string, unknown> = {
      model: req.model,
      messages: this.toWireMessages(req),
      max_tokens: req.maxTokens,
      stream: true,
    };
    if (!this.opts.quirks?.noStreamUsage) body.stream_options = { include_usage: true };
    if (req.temperature !== undefined) body.temperature = req.temperature;
    if (req.stopSequences?.length) body.stop = req.stopSequences;
    if (req.tools?.length) {
      body.tools = req.tools.map((t) => ({
        type: 'function',
        function: { name: t.name, description: t.description, parameters: t.parameters },
      }));
      if (req.parallelToolCalls === false) body.parallel_tool_calls = false;
    }

    const headers: Record<string, string> = {
      'content-type': 'application/json',
      ...this.opts.headers,
    };
    if (this.opts.apiKey) headers.authorization = `Bearer ${this.opts.apiKey}`;

    const url = `${this.opts.baseUrl.replace(/\/$/, '')}/chat/completions`;
    let res: Response;
    try {
      res = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body), signal });
    } catch (err) {
      if (err instanceof Error) (err as Error & { requestUrl?: string }).requestUrl = url;
      throw err;
    }

    if (!res.ok || !res.body) {
      const text = await res.text().catch(() => '');
      const retryAfter = parseRetryAfter(res.headers.get('retry-after'));
      throw new ProviderError(formatHttpError(res.status, text), {
        status: res.status,
        retryable: res.status === 429 || res.status >= 500,
        retryAfterMs: retryAfter,
      });
    }

    let stopReason: 'stop' | 'tool_use' | 'length' | 'refusal' = 'stop';
    let sawToolCall = false;
    const started = new Set<number>();
    let usage: { promptTokens?: number; completionTokens?: number } = {};

    for await (const ev of parseSSE(res.body)) {
      if (ev.data === '[DONE]') break;
      let chunk: OpenAIChunk;
      try {
        chunk = JSON.parse(ev.data) as OpenAIChunk;
      } catch {
        continue; // tolerate junk lines from quirky servers
      }
      if (chunk.usage) {
        usage = {
          promptTokens: chunk.usage.prompt_tokens,
          completionTokens: chunk.usage.completion_tokens,
        };
      }
      if (chunk.error) {
        throw new ProviderError(String(chunk.error.message ?? 'server error'), { retryable: false });
      }
      const choice = chunk.choices?.[0];
      if (!choice) continue;

      const delta = choice.delta ?? {};
      const reasoning = delta.reasoning_content ?? delta.reasoning;
      if (typeof reasoning === 'string' && reasoning.length > 0) {
        yield { type: 'thinking', delta: reasoning };
      }
      if (typeof delta.content === 'string' && delta.content.length > 0) {
        yield { type: 'text', delta: delta.content };
      }
      for (const tc of delta.tool_calls ?? []) {
        const index = tc.index ?? 0;
        sawToolCall = true;
        if (!started.has(index)) {
          started.add(index);
          yield {
            type: 'tool-call-start',
            index,
            id: tc.id ?? undefined,
            name: tc.function?.name ?? '',
          };
        }
        if (tc.function?.arguments) {
          yield { type: 'tool-call-delta', index, argsDelta: tc.function.arguments };
        }
      }
      if (choice.finish_reason) {
        stopReason =
          choice.finish_reason === 'tool_calls'
            ? 'tool_use'
            : choice.finish_reason === 'length'
              ? 'length'
              : choice.finish_reason === 'content_filter'
                ? 'refusal'
                : 'stop';
      }
    }

    yield {
      type: 'done',
      // Some servers report finish_reason "stop" even when tool calls were emitted.
      stopReason: sawToolCall ? 'tool_use' : stopReason,
      usage,
    };
  }

  private toWireMessages(req: ChatRequest): WireMessage[] {
    const out: WireMessage[] = [];
    let system = req.system;

    if (system && !this.opts.quirks?.noSystemRole) {
      out.push({ role: 'system', content: system });
      system = '';
    }

    for (const m of req.messages) {
      switch (m.role) {
        case 'system':
          out.push({ role: 'system', content: m.content });
          break;
        case 'user': {
          let content = m.content;
          if (system) {
            content = `[system instructions]\n${system}\n[/system instructions]\n\n${content}`;
            system = '';
          }
          out.push({ role: 'user', content });
          break;
        }
        case 'assistant': {
          const wire: WireMessage = { role: 'assistant', content: m.content || null };
          if (m.toolCalls?.length) {
            wire.tool_calls = m.toolCalls.map((tc) => ({
              id: tc.id,
              type: 'function',
              function: { name: tc.name, arguments: tc.rawArgs || JSON.stringify(tc.args) },
            }));
          }
          out.push(wire);
          break;
        }
        case 'toolResult':
          out.push({ role: 'tool', content: m.content, tool_call_id: m.toolCallId });
          break;
      }
    }
    return out;
  }
}

interface OpenAIChunk {
  choices?: Array<{
    delta?: {
      content?: string | null;
      reasoning_content?: string;
      reasoning?: string;
      tool_calls?: Array<{
        index?: number;
        id?: string | null;
        function?: { name?: string; arguments?: string };
      }>;
    };
    finish_reason?: string | null;
  }>;
  usage?: { prompt_tokens?: number; completion_tokens?: number } | null;
  error?: { message?: string };
}

function parseRetryAfter(header: string | null): number | undefined {
  if (!header) return undefined;
  const seconds = Number(header);
  if (!Number.isNaN(seconds)) return seconds * 1000;
  const date = Date.parse(header);
  return Number.isNaN(date) ? undefined : Math.max(0, date - Date.now());
}

function formatHttpError(status: number, body: string): string {
  let detail = body.slice(0, 300);
  try {
    const parsed = JSON.parse(body) as { error?: { message?: string } | string };
    if (typeof parsed.error === 'string') detail = parsed.error;
    else if (parsed.error?.message) detail = parsed.error.message;
  } catch {
    // keep raw body
  }
  return `HTTP ${status}: ${detail || 'request failed'}`;
}
