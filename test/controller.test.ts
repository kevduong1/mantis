import { describe, expect, it } from 'vitest';
import { AppController, type ControllerEngine } from '../src/app/controller.js';
import { EventBus, type AgentEvent, type PermissionDecision } from '../src/engine/events.js';
import { keyEvent } from '../src/tui/term/keys.js';
import { TUI } from '../src/tui/tui.js';
import { sleep } from '../src/util/async.js';
import { FakeTerm } from './fake-term.js';

class StubEngine implements ControllerEngine {
  bus = new EventBus();
  inputs: string[] = [];
  cancelled = 0;
  permissionResponses: Array<{ id: string; decision: PermissionDecision }> = [];
  turnActive = false;

  on(fn: (ev: AgentEvent) => void): () => void {
    return this.bus.on(fn);
  }
  async handleInput(text: string): Promise<void> {
    this.inputs.push(text);
  }
  cancel(): void {
    this.cancelled++;
  }
  respondPermission(id: string, decision: PermissionDecision): boolean {
    this.permissionResponses.push({ id, decision });
    return true;
  }
  state() {
    return { model: 'fake/model', mode: 'ask', turnActive: this.turnActive, todos: [], sessionId: 's1' };
  }
  async dispose(): Promise<void> {}
}

function setup() {
  const term = new FakeTerm({ cols: 60, rows: 16 });
  const tui = new TUI({ term, frameMs: 1 });
  const engine = new StubEngine();
  const controller = new AppController(engine, { tui });
  controller.start();
  return { term, tui, engine, controller };
}

const settle = () => sleep(30);

function allOutput(term: FakeTerm): string {
  return [...term.scrollback, ...term.visibleScreen()].join('\n');
}

describe('AppController', () => {
  it('echoes submitted input and forwards it to the engine', async () => {
    const { term, engine } = setup();
    await settle();
    for (const ch of 'fix the bug') term.sendKey({ kind: 'text', text: ch });
    term.sendKey(keyEvent('enter'));
    await settle();

    expect(engine.inputs).toEqual(['fix the bug']);
    expect(allOutput(term)).toContain('› fix the bug');
  });

  it('streams text live and commits it at assistant-final', async () => {
    const { term, engine } = setup();
    await settle();
    engine.bus.emit({ type: 'turn-start', turnId: 't' });
    engine.bus.emit({ type: 'text-delta', text: 'hello ' });
    engine.bus.emit({ type: 'text-delta', text: 'world' });
    await settle();
    expect(allOutput(term)).toContain('hello world');

    engine.bus.emit({
      type: 'assistant',
      message: { role: 'assistant', content: 'hello world', stopReason: 'stop' },
    });
    engine.bus.emit({ type: 'turn-end', turnId: 't', stopReason: 'stop', usage: {} });
    await settle();
    // committed exactly once (live view removed, scrollback holds it)
    const text = allOutput(term);
    expect(text.match(/hello world/g)).toHaveLength(1);
  });

  it('shows a live tool line, then commits the result line', async () => {
    const { term, engine } = setup();
    await settle();
    const call = { id: 'c1', name: 'read', args: { path: 'a.ts' }, rawArgs: '{}' };
    engine.bus.emit({ type: 'turn-start', turnId: 't' });
    engine.bus.emit({ type: 'tool-start', call });
    await settle();
    expect(allOutput(term)).toContain('read');

    engine.bus.emit({
      type: 'tool-end',
      callId: 'c1',
      durationMs: 50,
      result: { role: 'toolResult', toolCallId: 'c1', toolName: 'read', content: '1:hi' },
    });
    engine.bus.emit({ type: 'turn-end', turnId: 't', stopReason: 'stop', usage: {} });
    await settle();
    const out = allOutput(term);
    expect(out).toContain('✓ read a.ts');
    expect(out).toContain('1:hi');
  });

  it('routes permission requests through the dialog and back', async () => {
    const { term, engine } = setup();
    await settle();
    engine.bus.emit({
      type: 'permission-request',
      request: {
        id: 'p1',
        kind: 'tool',
        toolName: 'bash',
        summary: 'bash: npm install',
        options: [
          { id: 'allow', label: 'Allow' },
          { id: 'allow-always', label: 'Always' },
          { id: 'deny', label: 'Deny' },
        ],
      },
    });
    await settle();
    expect(allOutput(term)).toContain('permission: bash: npm install');

    term.sendKey({ kind: 'text', text: 'y' }); // hotkey
    await settle();
    expect(engine.permissionResponses).toEqual([{ id: 'p1', decision: { behavior: 'allow' } }]);
  });

  it('esc cancels an active turn', async () => {
    const { term, engine } = setup();
    await settle();
    engine.turnActive = true;
    term.sendKey(keyEvent('escape'));
    expect(engine.cancelled).toBe(1);
  });

  it('ctrl+c clears non-empty input instead of quitting', async () => {
    const { term, engine } = setup();
    await settle();
    term.sendKey({ kind: 'text', text: 'draft' });
    term.sendKey(keyEvent('c', { ctrl: true }));
    await settle();
    term.sendKey(keyEvent('enter'));
    await settle();
    expect(engine.inputs).toEqual([]); // cleared, so enter had nothing to submit
  });
});
