import http from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AnthropicAdapter, toAnthropicMessages } from '../src/providers/anthropic.js';
import type { Message } from '../src/engine/messages.js';
import type { ChatRequest, ProviderEvent } from '../src/providers/types.js';

/** SSE body replayed by the fixture server. */
const SSE_FIXTURE = [
  'event: message_start',
  'data: {"type":"message_start","message":{"usage":{"input_tokens":1234}}}',
  '',
  'event: content_block_start',
  'data: {"type":"content_block_start","index":0,"content_block":{"type":"text"}}',
  '',
  'event: content_block_delta',
  'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"I will read "}}',
  '',
  'event: content_block_delta',
  'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"the file."}}',
  '',
  'event: content_block_stop',
  'data: {"type":"content_block_stop","index":0}',
  '',
  'event: content_block_start',
  'data: {"type":"content_block_start","index":1,"content_block":{"type":"tool_use","id":"toolu_1","name":"read"}}',
  '',
  'event: content_block_delta',
  'data: {"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":"{\\"path\\":"}}',
  '',
  'event: content_block_delta',
  'data: {"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":"\\"a.ts\\"}"}}',
  '',
  'event: message_delta',
  'data: {"type":"message_delta","delta":{"stop_reason":"tool_use"},"usage":{"output_tokens":55}}',
  '',
  'event: message_stop',
  'data: {"type":"message_stop"}',
  '',
].join('\n');

let server: http.Server;
let baseUrl: string;
let lastRequestBody: Record<string, unknown> = {};

beforeAll(async () => {
  server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c: Buffer) => {
      body += c.toString('utf8');
    });
    req.on('end', () => {
      lastRequestBody = JSON.parse(body) as Record<string, unknown>;
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(SSE_FIXTURE);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  baseUrl = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
});

afterAll(() => {
  server.close();
});

describe('AnthropicAdapter', () => {
  it('maps the wire protocol to provider events', async () => {
    const adapter = new AnthropicAdapter({ id: 'anthropic', baseUrl, apiKey: 'test-key' });
    const req: ChatRequest = {
      model: 'claude-haiku-4-5',
      system: 'You are mantis.',
      messages: [{ role: 'user', content: 'read a.ts' }],
      tools: [{ name: 'read', description: 'Read a file.', parameters: { type: 'object' } }],
      maxTokens: 4096,
      parallelToolCalls: false,
    };

    const events: ProviderEvent[] = [];
    for await (const ev of adapter.stream(req, new AbortController().signal)) events.push(ev);

    expect(events).toEqual([
      { type: 'text', delta: 'I will read ' },
      { type: 'text', delta: 'the file.' },
      { type: 'tool-call-start', index: 1, id: 'toolu_1', name: 'read' },
      { type: 'tool-call-delta', index: 1, argsDelta: '{"path":' },
      { type: 'tool-call-delta', index: 1, argsDelta: '"a.ts"}' },
      {
        type: 'done',
        stopReason: 'tool_use',
        usage: { promptTokens: 1234, completionTokens: 55, cacheReadTokens: undefined },
      },
    ]);

    // request body shape
    expect(lastRequestBody.system).toBe('You are mantis.');
    expect(lastRequestBody.max_tokens).toBe(4096);
    expect(lastRequestBody.stream).toBe(true);
    expect((lastRequestBody.tools as Array<{ input_schema: unknown }>)[0]?.input_schema).toEqual({
      type: 'object',
    });
    expect(lastRequestBody.tool_choice).toEqual({ type: 'auto', disable_parallel_tool_use: true });
  });
});

describe('toAnthropicMessages', () => {
  it('converts tool calls and batches tool results into user blocks', () => {
    const messages: Message[] = [
      { role: 'user', content: 'fix it' },
      {
        role: 'assistant',
        content: 'reading',
        toolCalls: [
          { id: 'c1', name: 'read', args: { path: 'a.ts' }, rawArgs: '{"path":"a.ts"}' },
          { id: 'c2', name: 'read', args: { path: 'b.ts' }, rawArgs: '{"path":"b.ts"}' },
        ],
      },
      { role: 'toolResult', toolCallId: 'c1', toolName: 'read', content: '1:a' },
      { role: 'toolResult', toolCallId: 'c2', toolName: 'read', content: '1:b', isError: true },
      { role: 'user', content: 'now edit' },
    ];
    const wire = toAnthropicMessages(messages);
    expect(wire).toHaveLength(3);
    expect(wire[0]).toEqual({ role: 'user', content: [{ type: 'text', text: 'fix it' }] });
    expect(wire[1]?.role).toBe('assistant');
    expect(wire[1]?.content).toEqual([
      { type: 'text', text: 'reading' },
      { type: 'tool_use', id: 'c1', name: 'read', input: { path: 'a.ts' } },
      { type: 'tool_use', id: 'c2', name: 'read', input: { path: 'b.ts' } },
    ]);
    // both tool results AND the next user text merge into one user message
    expect(wire[2]?.role).toBe('user');
    expect(wire[2]?.content).toEqual([
      { type: 'tool_result', tool_use_id: 'c1', content: '1:a' },
      { type: 'tool_result', tool_use_id: 'c2', content: '1:b', is_error: true },
      { type: 'text', text: 'now edit' },
    ]);
  });

  it('drops empty aborted assistant messages and merges consecutive user turns', () => {
    const messages: Message[] = [
      { role: 'user', content: 'one' },
      { role: 'assistant', content: '', stopReason: 'aborted' },
      { role: 'user', content: 'two' },
    ];
    const wire = toAnthropicMessages(messages);
    expect(wire).toHaveLength(1);
    expect(wire[0]?.content).toEqual([
      { type: 'text', text: 'one' },
      { type: 'text', text: 'two' },
    ]);
  });
});
