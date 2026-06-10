import type { ChatRequest, ProviderAdapter, ProviderEvent } from '../../src/providers/types.js';
import { abortError } from '../../src/util/async.js';

export type ScriptStep =
  | ProviderEvent[]
  | ((req: ChatRequest) => ProviderEvent[] | Promise<ProviderEvent[]>)
  | ((req: ChatRequest, signal: AbortSignal) => AsyncIterable<ProviderEvent>);

/**
 * Programmable ProviderAdapter: each request consumes the next script step.
 * Steps can assert on the request and return canned events, making every loop
 * behavior deterministic without a model.
 */
export class ScriptedProvider implements ProviderAdapter {
  readonly id = 'scripted';
  readonly requests: ChatRequest[] = [];

  constructor(private steps: ScriptStep[]) {}

  async *stream(req: ChatRequest, signal: AbortSignal): AsyncGenerator<ProviderEvent> {
    this.requests.push(req);
    const step = this.steps[this.requests.length - 1];
    if (!step) {
      throw new Error(`scripted provider exhausted after ${this.requests.length - 1} steps`);
    }

    if (Array.isArray(step)) {
      for (const ev of step) {
        if (signal.aborted) throw abortError();
        yield ev;
      }
      return;
    }

    const result = (step as (req: ChatRequest, signal: AbortSignal) => unknown)(req, signal);
    if (isAsyncIterable(result)) {
      for await (const ev of result) {
        if (signal.aborted) throw abortError();
        yield ev as ProviderEvent;
      }
      return;
    }
    for (const ev of await (result as Promise<ProviderEvent[]> | ProviderEvent[])) {
      if (signal.aborted) throw abortError();
      yield ev;
    }
  }
}

function isAsyncIterable(v: unknown): v is AsyncIterable<unknown> {
  return typeof v === 'object' && v !== null && Symbol.asyncIterator in v;
}

/** Canned event builders. */
export function textStep(text: string): ProviderEvent[] {
  return [
    { type: 'text', delta: text },
    { type: 'done', stopReason: 'stop', usage: { promptTokens: 100, completionTokens: 20 } },
  ];
}

export function toolCallStep(name: string, args: unknown, opts: { id?: string } = {}): ProviderEvent[] {
  const raw = typeof args === 'string' ? args : JSON.stringify(args);
  return [
    { type: 'tool-call-start', index: 0, id: opts.id ?? `call_${name}_1`, name },
    // split args across deltas to exercise accumulation
    { type: 'tool-call-delta', index: 0, argsDelta: raw.slice(0, Math.ceil(raw.length / 2)) },
    { type: 'tool-call-delta', index: 0, argsDelta: raw.slice(Math.ceil(raw.length / 2)) },
    { type: 'done', stopReason: 'tool_use', usage: { promptTokens: 120, completionTokens: 30 } },
  ];
}

export function multiToolCallStep(calls: Array<{ name: string; args: unknown; id?: string }>): ProviderEvent[] {
  const events: ProviderEvent[] = [];
  calls.forEach((c, index) => {
    events.push({ type: 'tool-call-start', index, id: c.id ?? `call_${c.name}_${index}`, name: c.name });
    events.push({
      type: 'tool-call-delta',
      index,
      argsDelta: typeof c.args === 'string' ? c.args : JSON.stringify(c.args),
    });
  });
  events.push({ type: 'done', stopReason: 'tool_use', usage: {} });
  return events;
}
