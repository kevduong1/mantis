/**
 * Prompted tool-call codec (profile.toolMode === 'prompted'): makes models
 * with broken or absent native function calling usable. Tools are described
 * in the system prompt as terse signatures; the model emits Hermes-style
 *   <tool_call>{"name":"read","arguments":{...}}</tool_call>
 * blocks (qwen's own template tokens — llama/deepseek reproduce them from one
 * example). Implemented as a ProviderAdapter decorator that re-emits parsed
 * calls as synthetic tool-call events, so the engine loop is untouched.
 */
import type { Message } from '../engine/messages.js';
import { shortId } from '../util/ids.js';
import { extractJsonObject, parseToolArgs } from './json-repair.js';
import type { ChatRequest, ProviderAdapter, ProviderEvent, WireTool } from './types.js';

export const TOOL_CALL_OPEN = '<tool_call>';
export const TOOL_CALL_CLOSE = '</tool_call>';

// ---------------------------------------------------------------------------
// Tool docs (replace wire schemas — cheaper than native JSON Schema)
// ---------------------------------------------------------------------------

function signatureFor(tool: WireTool): string {
  const params = tool.parameters as { properties?: Record<string, unknown>; required?: string[] };
  const required = new Set(params.required ?? []);
  const names = Object.keys(params.properties ?? {});
  const sig = names.map((n) => (required.has(n) ? n : `${n}?`)).join(', ');
  return `${tool.name}(${sig}) — ${tool.description}`;
}

export function buildToolDocs(tools: WireTool[]): string {
  return [
    'You have tools. To use one, reply with EXACTLY this format and nothing after it:',
    `${TOOL_CALL_OPEN}{"name":"<tool>","arguments":{...}}${TOOL_CALL_CLOSE}`,
    '',
    'Tools:',
    ...tools.map(signatureFor),
    '',
    'Rules: one tool call per reply; "arguments" is a JSON object; wait for the tool result before continuing. When the task is complete, reply with plain text and no tool call.',
    'Example:',
    `${TOOL_CALL_OPEN}{"name":"read","arguments":{"path":"README.md","limit":20}}${TOOL_CALL_CLOSE}`,
  ].join('\n');
}

// ---------------------------------------------------------------------------
// Parsing
// ---------------------------------------------------------------------------

export interface PromptedCall {
  name: string;
  /** Arguments JSON text (re-serialized when the payload needed repair). */
  rawArgs: string;
}

/** Parses one tool-call payload ({"name":…,"arguments":…}); null = not a call. */
export function parseCallPayload(inner: string): PromptedCall | null {
  const candidate = extractJsonObject(inner) ?? inner;
  const parsed = parseToolArgs(candidate);
  if (!parsed.ok) return null;
  const obj = parsed.value;
  const name = typeof obj.name === 'string' ? obj.name.trim() : '';
  if (name === '') return null;
  const args = obj.arguments ?? obj.args ?? obj.parameters ?? {};
  if (typeof args === 'string') return { name, rawArgs: args };
  return { name, rawArgs: JSON.stringify(typeof args === 'object' && args !== null ? args : {}) };
}

/**
 * Fallback for models that ignore the tags and emit a fenced JSON call.
 * Returns the first parseable call found in the full text, or null.
 */
export function parseFencedCall(text: string): PromptedCall | null {
  const fences = text.matchAll(/```(?:json)?\s*([\s\S]*?)\s*```/g);
  for (const fence of fences) {
    const body = fence[1] ?? '';
    if (!body.includes('"name"')) continue;
    const call = parseCallPayload(body);
    if (call) return call;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Request preparation (history re-encoding)
// ---------------------------------------------------------------------------

function renderCall(name: string, rawArgs: string): string {
  return `${TOOL_CALL_OPEN}{"name":${JSON.stringify(name)},"arguments":${rawArgs.trim() || '{}'}}${TOOL_CALL_CLOSE}`;
}

/**
 * Servers without a tool template 400 (or garble) on role:"tool" and
 * tool_calls fields — bake calls into assistant text and results into user
 * messages instead.
 */
export function encodeHistory(messages: Message[]): Message[] {
  return messages.map((m): Message => {
    if (m.role === 'assistant' && m.toolCalls?.length) {
      // If the markup is already in the content (tag or fenced call left in
      // the text), don't render it twice — that teaches double-emission.
      const alreadyInline = m.content.includes(TOOL_CALL_OPEN) || (m.content.includes('```') && m.content.includes('"name"'));
      const rendered = alreadyInline ? '' : m.toolCalls.map((c) => renderCall(c.name, c.rawArgs)).join('\n');
      const content = [m.content.trim(), rendered].filter((s) => s !== '').join('\n');
      return { role: 'assistant', content, ...(m.stopReason ? { stopReason: m.stopReason } : {}) };
    }
    if (m.role === 'toolResult') {
      const flag = m.isError ? ' error="true"' : '';
      return { role: 'user', content: `<tool_result name="${m.toolName}"${flag}>\n${m.content}\n</tool_result>` };
    }
    return m;
  });
}

export function prepareRequest(req: ChatRequest): ChatRequest {
  if (!req.tools?.length) return req;
  const { tools: _tools, parallelToolCalls: _parallel, ...rest } = req;
  return {
    ...rest,
    system: `${req.system}\n\n${buildToolDocs(req.tools)}`,
    messages: encodeHistory(req.messages),
    stopSequences: [...(req.stopSequences ?? []), TOOL_CALL_CLOSE],
  };
}

// ---------------------------------------------------------------------------
// Streaming decorator
// ---------------------------------------------------------------------------

/** Length of the buffer suffix that could still grow into `marker`. */
function partialSuffixLen(text: string, marker: string): number {
  const max = Math.min(text.length, marker.length - 1);
  for (let len = max; len > 0; len--) {
    if (text.endsWith(marker.slice(0, len))) return len;
  }
  return 0;
}

export class PromptedCodecAdapter implements ProviderAdapter {
  readonly id: string;

  constructor(private inner: ProviderAdapter) {
    this.id = `${inner.id}+prompted`;
  }

  async *stream(req: ChatRequest, signal: AbortSignal): AsyncGenerator<ProviderEvent> {
    if (!req.tools?.length) {
      // noToolsFinal step, title generation, summarizer — plain passthrough.
      yield* this.inner.stream(req, signal);
      return;
    }

    const prepared = prepareRequest(req);
    let buffer = ''; // emitted-text holdback (may end in a partial open tag)
    let collected = ''; // payload inside an open tool_call block
    let collecting = false;
    let fullText = ''; // everything emitted as text (fenced-call fallback)
    let callIndex = 0;
    let sawCall = false;
    let done: ProviderEvent | null = null;

    const emitCall = (call: PromptedCall): ProviderEvent[] => {
      sawCall = true;
      const index = callIndex++;
      return [
        { type: 'tool-call-start', index, id: `p_${shortId(6)}`, name: call.name },
        { type: 'tool-call-delta', index, argsDelta: call.rawArgs },
      ];
    };

    for await (const ev of this.inner.stream(prepared, signal)) {
      if (ev.type === 'done') {
        done = ev;
        continue;
      }
      if (ev.type !== 'text') {
        yield ev;
        continue;
      }

      buffer += ev.delta;
      // Drain the buffer: text out, tool_call payloads captured.
      while (buffer !== '') {
        if (collecting) {
          // The close tag itself can split across chunks — search the
          // accumulated payload, not just this chunk.
          collected += buffer;
          buffer = '';
          const close = collected.indexOf(TOOL_CALL_CLOSE);
          if (close === -1) break;
          const payload = collected.slice(0, close);
          buffer = collected.slice(close + TOOL_CALL_CLOSE.length);
          collected = '';
          collecting = false;
          const call = parseCallPayload(payload);
          if (call) {
            for (const e of emitCall(call)) yield e;
          } else {
            // Not actually a call — surface the block as text.
            const raw = `${TOOL_CALL_OPEN}${payload}${TOOL_CALL_CLOSE}`;
            fullText += raw;
            yield { type: 'text', delta: raw };
          }
          continue;
        }

        const open = buffer.indexOf(TOOL_CALL_OPEN);
        if (open !== -1) {
          const before = buffer.slice(0, open);
          if (before !== '') {
            fullText += before;
            yield { type: 'text', delta: before };
          }
          buffer = buffer.slice(open + TOOL_CALL_OPEN.length);
          collecting = true;
          continue;
        }

        const hold = partialSuffixLen(buffer, TOOL_CALL_OPEN);
        const safe = buffer.slice(0, buffer.length - hold);
        if (safe !== '') {
          fullText += safe;
          yield { type: 'text', delta: safe };
        }
        buffer = buffer.slice(buffer.length - hold);
        break;
      }
    }

    // Flush. The COMMON path ends here: the server stops on the
    // "</tool_call>" stop sequence, leaving a complete payload still open.
    if (collecting) {
      const call = parseCallPayload(collected);
      if (call) {
        for (const e of emitCall(call)) yield e;
      } else if (collected.trim() !== '') {
        const raw = `${TOOL_CALL_OPEN}${collected}`;
        fullText += raw;
        yield { type: 'text', delta: raw };
      }
    } else if (buffer !== '') {
      fullText += buffer;
      yield { type: 'text', delta: buffer };
    }

    if (!sawCall) {
      const fenced = parseFencedCall(fullText);
      if (fenced) for (const e of emitCall(fenced)) yield e;
    }

    if (done && done.type === 'done') {
      yield { type: 'done', stopReason: sawCall ? 'tool_use' : done.stopReason, usage: done.usage };
    }
  }
}
