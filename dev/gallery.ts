/**
 * Manual QA: drives the real TUI with a scripted fake engine — no model, no
 * network. Run with `npm run gallery` in different terminals (iTerm2,
 * Terminal.app, kitty, VS Code) and eyeball: flicker-free streaming, resize,
 * permission dialog, cancel, teardown.
 */
import { AppController, type ControllerEngine } from '../src/app/controller.js';
import { EventBus, type AgentEvent, type PermissionDecision } from '../src/engine/events.js';
import { sleep } from '../src/util/async.js';

const LOREM = `Here's what I found in the codebase.

The renderer keeps a virtual frame and diffs against the previous paint, rewriting only changed rows. Finalized blocks are committed into native scrollback, so you can scroll up with your mouse like a normal terminal session.

Let me demonstrate a tool call next — and some streaming text that wraps across multiple lines to exercise the word-wrapping logic with a really long sentence that just keeps going and going.`;

class FakeEngine implements ControllerEngine {
  private bus = new EventBus();
  private aborted = false;
  private pendingPermission: ((d: PermissionDecision) => void) | null = null;
  private scenario = 0;

  on(fn: (ev: AgentEvent) => void): () => void {
    return this.bus.on(fn);
  }

  async handleInput(text: string): Promise<void> {
    this.aborted = false;
    const scenarios = [
      () => this.streamingDemo(),
      () => this.toolDemo(),
      () => this.permissionDemo(),
      () => this.errorDemo(),
    ];
    const run = scenarios[this.scenario % scenarios.length] as () => Promise<void>;
    this.scenario++;
    this.bus.emit({ type: 'status', level: 'info', message: `demo ${this.scenario}: "${text}"` });
    await run();
  }

  private async streamingDemo(): Promise<void> {
    this.bus.emit({ type: 'turn-start', turnId: 't1' });
    await sleep(400);
    for (const word of LOREM.split(/(?<= )/)) {
      if (this.aborted) break;
      this.bus.emit({ type: 'text-delta', text: word });
      await sleep(12);
    }
    this.bus.emit({
      type: 'assistant',
      message: { role: 'assistant', content: LOREM, stopReason: 'stop' },
    });
    this.bus.emit({ type: 'turn-end', turnId: 't1', stopReason: this.aborted ? 'aborted' : 'stop', usage: {} });
  }

  private async toolDemo(): Promise<void> {
    this.bus.emit({ type: 'turn-start', turnId: 't2' });
    const call = {
      id: 'c1',
      name: 'read',
      args: { path: 'src/index.ts' },
      rawArgs: '{"path":"src/index.ts"}',
    };
    await sleep(300);
    this.bus.emit({ type: 'tool-start', call });
    await sleep(900);
    this.bus.emit({
      type: 'tool-end',
      callId: 'c1',
      durationMs: 900,
      result: {
        role: 'toolResult',
        toolCallId: 'c1',
        toolName: 'read',
        content: '1:export const hello = "world";',
      },
    });
    const call2 = { id: 'c2', name: 'bash', args: { command: 'npm test' }, rawArgs: '{}' };
    this.bus.emit({ type: 'tool-start', call: call2 });
    await sleep(1200);
    this.bus.emit({
      type: 'tool-end',
      callId: 'c2',
      durationMs: 1200,
      result: {
        role: 'toolResult',
        toolCallId: 'c2',
        toolName: 'bash',
        content: 'all 128 tests passed',
      },
    });
    this.bus.emit({ type: 'text-delta', text: 'Both tools finished. ✓' });
    this.bus.emit({
      type: 'assistant',
      message: { role: 'assistant', content: 'Both tools finished. ✓', stopReason: 'stop' },
    });
    this.bus.emit({ type: 'turn-end', turnId: 't2', stopReason: 'stop', usage: {} });
  }

  private async permissionDemo(): Promise<void> {
    this.bus.emit({ type: 'turn-start', turnId: 't3' });
    await sleep(300);
    const decision = await new Promise<PermissionDecision>((resolve) => {
      this.pendingPermission = resolve;
      this.bus.emit({
        type: 'permission-request',
        request: {
          id: 'p1',
          kind: 'tool',
          toolName: 'bash',
          summary: 'bash: rm -rf node_modules && npm install',
          detail: 'rm -rf node_modules && npm install',
          options: [
            { id: 'allow', label: 'Allow' },
            { id: 'allow-always', label: 'Allow bash for this session' },
            { id: 'deny', label: 'Deny' },
          ],
        },
      });
    });
    this.bus.emit({ type: 'permission-resolved', id: 'p1', behavior: decision.behavior });
    this.bus.emit({
      type: 'status',
      level: 'info',
      message: `you chose: ${decision.behavior}${decision.remember ? ' (remembered)' : ''}`,
    });
    this.bus.emit({ type: 'turn-end', turnId: 't3', stopReason: 'stop', usage: {} });
  }

  private async errorDemo(): Promise<void> {
    this.bus.emit({ type: 'turn-start', turnId: 't4' });
    await sleep(300);
    this.bus.emit({ type: 'status', level: 'warn', message: 'request failed (http_500); retrying in 1s (1/2)' });
    await sleep(800);
    this.bus.emit({ type: 'error', code: 'provider', message: 'connection refused — is ollama running?', retryable: false });
    this.bus.emit({ type: 'turn-end', turnId: 't4', stopReason: 'error', usage: {} });
  }

  cancel(): void {
    this.aborted = true;
  }

  respondPermission(id: string, decision: PermissionDecision): boolean {
    this.pendingPermission?.(decision);
    this.pendingPermission = null;
    return true;
  }

  state() {
    return {
      model: 'gallery/fake-model',
      mode: 'ask',
      turnActive: false,
      todos: [],
      sessionId: 'gallery-session',
    };
  }

  async dispose(): Promise<void> {}
}

const controller = new AppController(new FakeEngine());
controller.start();
