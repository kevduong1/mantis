import { describe, expect, it } from 'vitest';
import { LoopDetector } from '../src/engine/loop-detect.js';
import type { AssistantMessage, ToolCall, ToolResultMessage } from '../src/engine/messages.js';

function step(content: string, call?: { name: string; args: string }): AssistantMessage {
  return {
    role: 'assistant',
    content,
    ...(call
      ? {
          toolCalls: [
            { id: 'c', name: call.name, args: safeParse(call.args), rawArgs: call.args },
          ],
        }
      : {}),
  };
}

function safeParse(raw: string): Record<string, unknown> {
  try {
    return JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return {};
  }
}

describe('LoopDetector', () => {
  it('nudges at 3 identical steps and stops at 5', () => {
    const d = new LoopDetector();
    const repeated = step('', { name: 'read', args: '{"path":"a.ts"}' });
    expect(d.checkStep(repeated)).toBe('ok');
    expect(d.checkStep(repeated)).toBe('ok');
    expect(d.checkStep(repeated)).toBe('nudge');
    expect(d.checkStep(repeated)).toBe('nudge');
    expect(d.checkStep(repeated)).toBe('stop');
  });

  it('resets on a different step', () => {
    const d = new LoopDetector();
    const a = step('', { name: 'read', args: '{"path":"a.ts"}' });
    const b = step('', { name: 'read', args: '{"path":"b.ts"}' });
    d.checkStep(a);
    d.checkStep(a);
    expect(d.checkStep(b)).toBe('ok');
    expect(d.checkStep(b)).toBe('ok');
    expect(d.checkStep(b)).toBe('nudge');
  });

  it('detects A-B-A-B cycles', () => {
    const d = new LoopDetector();
    const a = step('', { name: 'read', args: '{"path":"a.ts"}' });
    const b = step('', { name: 'read', args: '{"path":"b.ts"}' });
    const verdicts: string[] = [];
    for (let i = 0; i < 5; i++) {
      verdicts.push(d.checkStep(a));
      verdicts.push(d.checkStep(b));
    }
    // 3 full A-B repetitions → nudge; 5 → stop
    expect(verdicts.slice(0, 5)).toEqual(['ok', 'ok', 'ok', 'ok', 'ok']);
    expect(verdicts[5]).toBe('nudge'); // step 6 completes the 3rd A-B block
    expect(verdicts[9]).toBe('stop'); // step 10 completes the 5th
  });

  it('detects A-B-C cycles', () => {
    const d = new LoopDetector();
    const steps = ['a.ts', 'b.ts', 'c.ts'].map((p) => step('', { name: 'read', args: `{"path":"${p}"}` }));
    const verdicts: string[] = [];
    for (let i = 0; i < 3; i++) for (const s of steps) verdicts.push(d.checkStep(s));
    expect(verdicts[8]).toBe('nudge'); // step 9 completes the 3rd A-B-C block
  });

  it('catches repeats that only vary a numeric arg or the narration', () => {
    const d = new LoopDetector();
    // same grep, shrinking limit each time, different narration — exact sig never repeats
    expect(d.checkStep(step('try 1', { name: 'grep', args: '{"pattern":"foo","limit":30}' }))).toBe('ok');
    expect(d.checkStep(step('try 2', { name: 'grep', args: '{"pattern":"foo","limit":25}' }))).toBe('ok');
    expect(d.checkStep(step('try 3', { name: 'grep', args: '{"pattern":"foo","limit":10}' }))).toBe('ok');
    expect(d.checkStep(step('try 4', { name: 'grep', args: '{"pattern":"foo","limit":5}' }))).toBe('nudge');
  });

  it('treats monotonically advancing numeric args as paging, not a loop', () => {
    const d = new LoopDetector();
    for (let offset = 0; offset < 1200; offset += 100) {
      expect(d.checkStep(step('', { name: 'read', args: `{"path":"big.ts","offset":${offset}}` }))).toBe('ok');
    }
  });

  it('nudges when the same failing call repeats', () => {
    const d = new LoopDetector();
    const call: ToolCall = { id: 'c', name: 'edit', args: {}, rawArgs: '{"path":"x"}' };
    const fail: ToolResultMessage = { role: 'toolResult', toolCallId: 'c', toolName: 'edit', content: 'nope', isError: true };
    expect(d.checkFailedCall(call, fail)).toBe('ok');
    expect(d.checkFailedCall(call, fail)).toBe('nudge');
    // success resets
    const ok: ToolResultMessage = { role: 'toolResult', toolCallId: 'c', toolName: 'edit', content: 'done' };
    expect(d.checkFailedCall(call, ok)).toBe('ok');
    expect(d.checkFailedCall(call, fail)).toBe('ok');
  });
});
