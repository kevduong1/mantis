import { describe, expect, it } from 'vitest';
import { LoopDetector } from '../src/engine/loop-detect.js';
import type { AssistantMessage, ToolCall, ToolResultMessage } from '../src/engine/messages.js';

function step(content: string, call?: { name: string; args: string }): AssistantMessage {
  return {
    role: 'assistant',
    content,
    ...(call
      ? { toolCalls: [{ id: 'c', name: call.name, args: {}, rawArgs: call.args }] }
      : {}),
  };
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
