import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createEngine, type EngineOptions } from '../src/engine/engine.js';
import type { AgentEvent } from '../src/engine/events.js';
import type { Message } from '../src/engine/messages.js';
import {
  buildToolDocs,
  encodeHistory,
  parseCallPayload,
  parseFencedCall,
  prepareRequest,
  PromptedCodecAdapter,
  TOOL_CALL_CLOSE,
  TOOL_CALL_OPEN,
} from '../src/providers/prompted-codec.js';
import type { ChatRequest, ProviderAdapter, ProviderEvent, WireTool } from '../src/providers/types.js';
import { ScriptedProvider, type ScriptStep } from './fakes/scripted-provider.js';

const READ_TOOL: WireTool = {
  name: 'read',
  description: 'Read a file.',
  parameters: {
    type: 'object',
    properties: { path: { type: 'string' }, offset: { type: 'number' }, limit: { type: 'number' } },
    required: ['path'],
  },
};

describe('parseCallPayload', () => {
  it('parses a clean payload', () => {
    expect(parseCallPayload('{"name":"read","arguments":{"path":"a.ts"}}')).toEqual({
      name: 'read',
      rawArgs: '{"path":"a.ts"}',
    });
  });

  it('accepts args/parameters aliases', () => {
    expect(parseCallPayload('{"name":"read","args":{"path":"a.ts"}}')?.rawArgs).toBe('{"path":"a.ts"}');
    expect(parseCallPayload('{"name":"read","parameters":{"path":"a.ts"}}')?.rawArgs).toBe('{"path":"a.ts"}');
  });

  it('passes string arguments through for the loop repair ladder', () => {
    expect(parseCallPayload('{"name":"read","arguments":"{\\"path\\":\\"a.ts\\"}"}')?.rawArgs).toBe('{"path":"a.ts"}');
  });

  it('repairs sloppy JSON', () => {
    const call = parseCallPayload("{'name': 'read', 'arguments': {'path': 'a.ts'},}");
    expect(call?.name).toBe('read');
    expect(JSON.parse(call?.rawArgs ?? '{}')).toEqual({ path: 'a.ts' });
  });

  it('parses an unclosed payload (stop sequence ate the brace)', () => {
    const call = parseCallPayload('{"name":"read","arguments":{"path":"a.ts"');
    expect(call?.name).toBe('read');
    expect(JSON.parse(call?.rawArgs ?? '{}')).toEqual({ path: 'a.ts' });
  });

  it('rejects payloads without a name', () => {
    expect(parseCallPayload('{"arguments":{"path":"a.ts"}}')).toBeNull();
    expect(parseCallPayload('not json at all')).toBeNull();
  });
});

describe('parseFencedCall', () => {
  it('finds a call in a json fence', () => {
    const text = 'Let me read it.\n```json\n{"name":"read","arguments":{"path":"a.ts"}}\n```\n';
    expect(parseFencedCall(text)?.name).toBe('read');
  });

  it('ignores fences without a name field', () => {
    expect(parseFencedCall('```json\n{"path":"a.ts"}\n```')).toBeNull();
    expect(parseFencedCall('no fences here')).toBeNull();
  });
});

describe('buildToolDocs', () => {
  it('renders terse signatures with optional markers and an example', () => {
    const docs = buildToolDocs([READ_TOOL]);
    expect(docs).toContain('read(path, offset?, limit?) — Read a file.');
    expect(docs).toContain(`${TOOL_CALL_OPEN}{"name":"<tool>","arguments":{...}}${TOOL_CALL_CLOSE}`);
    expect(docs).toContain('one tool call per reply');
    expect(docs).toContain('"name":"read"');
  });
});

describe('encodeHistory / prepareRequest', () => {
  it('bakes tool calls into assistant text and results into user messages', () => {
    const messages: Message[] = [
      { role: 'user', content: 'go' },
      {
        role: 'assistant',
        content: 'reading',
        toolCalls: [{ id: 'c1', name: 'read', args: { path: 'a.ts' }, rawArgs: '{"path":"a.ts"}' }],
      },
      { role: 'toolResult', toolCallId: 'c1', toolName: 'read', content: '1:hello' },
      { role: 'toolResult', toolCallId: 'c2', toolName: 'bash', content: 'boom', isError: true },
    ];
    const encoded = encodeHistory(messages);
    expect(encoded[1]?.role).toBe('assistant');
    expect(encoded[1]?.content).toBe(`reading\n${TOOL_CALL_OPEN}{"name":"read","arguments":{"path":"a.ts"}}${TOOL_CALL_CLOSE}`);
    expect((encoded[1] as { toolCalls?: unknown }).toolCalls).toBeUndefined();
    expect(encoded[2]).toMatchObject({ role: 'user' });
    expect(encoded[2]?.content).toContain('<tool_result name="read">');
    expect(encoded[2]?.content).toContain('1:hello');
    expect(encoded[3]?.content).toContain('<tool_result name="bash" error="true">');
  });

  it('does not double-render calls already inline in the content', () => {
    const messages: Message[] = [
      {
        role: 'assistant',
        content: `${TOOL_CALL_OPEN}{"name":"read","arguments":{}}${TOOL_CALL_CLOSE}`,
        toolCalls: [{ id: 'c1', name: 'read', args: {}, rawArgs: '{}' }],
      },
    ];
    const encoded = encodeHistory(messages);
    expect(encoded[0]?.content.match(/<tool_call>/g)).toHaveLength(1);
  });

  it('prepares the request: docs in, wire tools out, stop sequence added', () => {
    const req: ChatRequest = {
      model: 'm',
      system: 'base',
      messages: [{ role: 'user', content: 'hi' }],
      tools: [READ_TOOL],
      maxTokens: 100,
      parallelToolCalls: true,
      stopSequences: ['<<<'],
    };
    const prepared = prepareRequest(req);
    expect(prepared.tools).toBeUndefined();
    expect(prepared.parallelToolCalls).toBeUndefined();
    expect(prepared.system).toContain('base');
    expect(prepared.system).toContain('read(path, offset?, limit?)');
    expect(prepared.stopSequences).toEqual(['<<<', TOOL_CALL_CLOSE]);
  });

  it('passes tool-less requests through untouched', () => {
    const req: ChatRequest = { model: 'm', system: 's', messages: [], maxTokens: 10 };
    expect(prepareRequest(req)).toBe(req);
  });
});

// ---------------------------------------------------------------------------
// streaming decorator
// ---------------------------------------------------------------------------

function chunkedAdapter(chunks: string[], stopReason: 'stop' | 'stop_sequence' = 'stop'): ProviderAdapter {
  return {
    id: 'fake',
    async *stream() {
      for (const c of chunks) yield { type: 'text', delta: c } as ProviderEvent;
      yield { type: 'done', stopReason, usage: { promptTokens: 10, completionTokens: 5 } } as ProviderEvent;
    },
  };
}

async function collect(adapter: ProviderAdapter, req: ChatRequest): Promise<ProviderEvent[]> {
  const out: ProviderEvent[] = [];
  for await (const ev of adapter.stream(req, new AbortController().signal)) out.push(ev);
  return out;
}

const TOOLS_REQ: ChatRequest = {
  model: 'm',
  system: 's',
  messages: [{ role: 'user', content: 'hi' }],
  tools: [READ_TOOL],
  maxTokens: 100,
};

function textOf(events: ProviderEvent[]): string {
  return events.filter((e) => e.type === 'text').map((e) => (e.type === 'text' ? e.delta : '')).join('');
}

function callsOf(events: ProviderEvent[]): Array<{ name: string; args: string }> {
  const calls = new Map<number, { name: string; args: string }>();
  for (const ev of events) {
    if (ev.type === 'tool-call-start') calls.set(ev.index, { name: ev.name, args: '' });
    if (ev.type === 'tool-call-delta') {
      const c = calls.get(ev.index);
      if (c) c.args += ev.argsDelta;
    }
  }
  return [...calls.values()];
}

describe('PromptedCodecAdapter streaming', () => {
  it('parses a complete tag block and rewrites the stop reason', async () => {
    const codec = new PromptedCodecAdapter(
      chunkedAdapter([`I'll read it.\n${TOOL_CALL_OPEN}{"name":"read","arguments":{"path":"a.ts"}}${TOOL_CALL_CLOSE} trailing`]),
    );
    const events = await collect(codec, TOOLS_REQ);
    expect(callsOf(events)).toEqual([{ name: 'read', args: '{"path":"a.ts"}' }]);
    expect(textOf(events)).toBe("I'll read it.\n trailing");
    const done = events.find((e) => e.type === 'done');
    expect(done?.type === 'done' && done.stopReason).toBe('tool_use');
  });

  it('handles markers split across chunks', async () => {
    const codec = new PromptedCodecAdapter(
      chunkedAdapter(['before <tool', '_call>{"name":"read","argu', 'ments":{"path":"a.ts"}}</tool', '_call> after']),
    );
    const events = await collect(codec, TOOLS_REQ);
    expect(callsOf(events)).toEqual([{ name: 'read', args: '{"path":"a.ts"}' }]);
    expect(textOf(events)).toBe('before  after');
  });

  it('parses an unclosed block when the stop sequence ate the close tag', async () => {
    const codec = new PromptedCodecAdapter(
      chunkedAdapter([`${TOOL_CALL_OPEN}{"name":"read","arguments":{"path":"a.ts"}}`], 'stop_sequence'),
    );
    const events = await collect(codec, TOOLS_REQ);
    expect(callsOf(events)).toEqual([{ name: 'read', args: '{"path":"a.ts"}' }]);
    const done = events.find((e) => e.type === 'done');
    expect(done?.type === 'done' && done.stopReason).toBe('tool_use');
  });

  it('falls back to a fenced call when no tags appear', async () => {
    const codec = new PromptedCodecAdapter(
      chunkedAdapter(['Let me check.\n```json\n{"name":"read","arguments":{"path":"a.ts"}}\n```']),
    );
    const events = await collect(codec, TOOLS_REQ);
    expect(callsOf(events)).toEqual([{ name: 'read', args: '{"path":"a.ts"}' }]);
  });

  it('re-emits unparseable blocks as text and keeps the stop reason', async () => {
    const codec = new PromptedCodecAdapter(
      chunkedAdapter([`${TOOL_CALL_OPEN}this is not a call${TOOL_CALL_CLOSE}`]),
    );
    const events = await collect(codec, TOOLS_REQ);
    expect(callsOf(events)).toEqual([]);
    expect(textOf(events)).toContain('this is not a call');
    const done = events.find((e) => e.type === 'done');
    expect(done?.type === 'done' && done.stopReason).toBe('stop');
  });

  it('leaves tool-less requests untouched (no parsing)', async () => {
    const codec = new PromptedCodecAdapter(chunkedAdapter([`summary with ${TOOL_CALL_OPEN} markers ${TOOL_CALL_CLOSE}`]));
    const req: ChatRequest = { model: 'm', system: 's', messages: [], maxTokens: 10 };
    const events = await collect(codec, req);
    expect(callsOf(events)).toEqual([]);
    expect(textOf(events)).toContain('<tool_call>');
  });
});

// ---------------------------------------------------------------------------
// loop-level roundtrip
// ---------------------------------------------------------------------------

describe('prompted mode end to end', () => {
  let tmp: string;
  let workDir: string;

  beforeEach(async () => {
    tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'mantis-prompted-'));
    process.env.MANTIS_HOME = path.join(tmp, '.mantis');
    workDir = path.join(tmp, 'work');
    await fs.mkdir(workDir, { recursive: true });
    await fs.writeFile(path.join(workDir, 'notes.txt'), 'the secret is 42\n');
  });

  afterEach(async () => {
    delete process.env.MANTIS_HOME;
    await fs.rm(tmp, { recursive: true, force: true });
  });

  it('runs a read roundtrip on a server with no native tool calling', async () => {
    const steps: ScriptStep[] = [
      [
        { type: 'text', delta: `Reading.\n${TOOL_CALL_OPEN}{"name":"read","arguments":{"path":"notes.txt"}}` },
        { type: 'done', stopReason: 'stop_sequence', usage: { promptTokens: 50, completionTokens: 10 } },
      ],
      [
        { type: 'text', delta: 'The secret is 42.' },
        { type: 'done', stopReason: 'stop', usage: { promptTokens: 80, completionTokens: 10 } },
      ],
    ];
    const provider = new ScriptedProvider(steps);
    const engine = await createEngine({
      cwd: workDir,
      model: 'ollama/test-model',
      adapterFactory: () => provider,
      permissionHandler: async () => ({ behavior: 'allow' }),
      configOverrides: {
        sessionTitles: false,
        models: {
          'ollama/test-model': { toolMode: 'prompted', supportsTools: false, toolProfile: 'core' },
        },
      },
    } satisfies EngineOptions);
    const events: AgentEvent[] = [];
    engine.on((ev) => events.push(ev));

    await engine.handleInput('what is the secret?');
    await engine.dispose();

    // request 1: docs replace wire tools
    const req1 = provider.requests[0] as ChatRequest;
    expect(req1.tools).toBeUndefined();
    expect(req1.system).toContain('read(path, offset?, limit?)');
    expect(req1.stopSequences).toContain(TOOL_CALL_CLOSE);

    // the read actually executed
    const toolEnd = events.find((e) => e.type === 'tool-end');
    expect(toolEnd?.type === 'tool-end' && toolEnd.result.toolName).toBe('read');
    expect(toolEnd?.type === 'tool-end' && toolEnd.result.content).toContain('the secret is 42');

    // request 2: history re-encoded for a server without a tool template
    const req2 = provider.requests[1] as ChatRequest;
    expect(req2.messages.some((m) => m.role === 'toolResult')).toBe(false);
    const assistant = req2.messages.find((m) => m.role === 'assistant');
    expect(assistant?.content).toContain(`${TOOL_CALL_OPEN}{"name":"read"`);
    const toolResult = req2.messages.find((m) => m.role === 'user' && m.content.includes('<tool_result name="read">'));
    expect(toolResult?.content).toContain('the secret is 42');

    const turnEnd = events.find((e) => e.type === 'turn-end');
    expect(turnEnd?.type === 'turn-end' && turnEnd.stopReason).toBe('stop');
  });
});
