import { describe, expect, it } from 'vitest';
import { parseSSE, type SSEEvent } from '../src/providers/sse.js';

async function collect(chunks: Uint8Array[]): Promise<SSEEvent[]> {
  async function* gen() {
    for (const c of chunks) yield c;
  }
  const out: SSEEvent[] = [];
  for await (const ev of parseSSE(gen())) out.push(ev);
  return out;
}

const FIXTURE = [
  ': keep-alive comment',
  'data: {"a":1}',
  '',
  'event: message_start',
  'data: {"b":"héllo ✓"}', // multi-byte UTF-8 to exercise decoder splits
  '',
  'data: line one',
  'data: line two',
  '',
  'data: [DONE]',
  '',
].join('\n');

const EXPECTED: SSEEvent[] = [
  { event: 'message', data: '{"a":1}' },
  { event: 'message_start', data: '{"b":"héllo ✓"}' },
  { event: 'message', data: 'line one\nline two' },
  { event: 'message', data: '[DONE]' },
];

describe('parseSSE', () => {
  it('parses a whole-buffer fixture', async () => {
    expect(await collect([Buffer.from(FIXTURE)])).toEqual(EXPECTED);
  });

  it('parses CRLF line endings', async () => {
    const crlf = FIXTURE.replace(/\n/g, '\r\n');
    expect(await collect([Buffer.from(crlf)])).toEqual(EXPECTED);
  });

  it('is chunk-boundary safe: split at every byte offset', async () => {
    const bytes = Buffer.from(FIXTURE);
    for (let i = 1; i < bytes.length; i++) {
      const events = await collect([bytes.subarray(0, i), bytes.subarray(i)]);
      expect(events, `split at byte ${i}`).toEqual(EXPECTED);
    }
  });

  it('survives byte-at-a-time delivery', async () => {
    const bytes = Buffer.from(FIXTURE);
    const chunks: Uint8Array[] = [];
    for (let i = 0; i < bytes.length; i++) chunks.push(bytes.subarray(i, i + 1));
    expect(await collect(chunks)).toEqual(EXPECTED);
  });

  it('flushes a trailing event with no final newline', async () => {
    const events = await collect([Buffer.from('data: tail')]);
    expect(events).toEqual([{ event: 'message', data: 'tail' }]);
  });

  it('handles "data:" with no space and empty data', async () => {
    const events = await collect([Buffer.from('data:x\n\ndata:\n\n')]);
    expect(events).toEqual([
      { event: 'message', data: 'x' },
      { event: 'message', data: '' },
    ]);
  });
});
