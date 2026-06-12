import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createEngine, type EngineOptions } from '../src/engine/engine.js';
import type { AgentEvent } from '../src/engine/events.js';
import type { ChatRequest, ProviderEvent } from '../src/providers/types.js';
import { SessionStore } from '../src/session/store.js';
import { listSessions } from '../src/session/list.js';
import { abortError } from '../src/util/async.js';
import { ScriptedProvider, textStep, toolCallStep, type ScriptStep } from './fakes/scripted-provider.js';

let tmp: string;
let workDir: string;

beforeEach(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'mantis-loop-'));
  process.env.MANTIS_HOME = path.join(tmp, '.mantis');
  workDir = path.join(tmp, 'work');
  await fs.mkdir(workDir, { recursive: true });
});

afterEach(async () => {
  delete process.env.MANTIS_HOME;
  await fs.rm(tmp, { recursive: true, force: true });
});

async function makeEngine(steps: ScriptStep[], opts: Partial<EngineOptions> = {}) {
  const provider = new ScriptedProvider(steps);
  const engine = await createEngine({
    cwd: workDir,
    model: 'ollama/test-model',
    adapterFactory: () => provider,
    permissionHandler: async () => ({ behavior: 'allow' }),
    configOverrides: { sessionTitles: false },
    ...opts,
  });
  const events: AgentEvent[] = [];
  engine.on((ev) => events.push(ev));
  return { engine, provider, events };
}

function eventTypes(events: AgentEvent[]): string[] {
  return events.map((e) => e.type);
}

describe('agent loop', () => {
  it('runs a text-only turn and persists the transcript', async () => {
    const { engine, provider, events } = await makeEngine([textStep('hello there')]);
    await engine.handleInput('hi');
    await engine.dispose();

    expect(eventTypes(events)).toContain('text-delta');
    expect(eventTypes(events)).toContain('turn-end');
    const turnEnd = events.find((e) => e.type === 'turn-end');
    expect(turnEnd?.type === 'turn-end' && turnEnd.stopReason).toBe('stop');

    // request shape
    expect(provider.requests).toHaveLength(1);
    const req = provider.requests[0] as ChatRequest;
    expect(req.system).toContain('You are mantis');
    expect(req.messages.at(-1)).toMatchObject({ role: 'user', content: 'hi' });
    // 32k-context profile resolves to the "core" tool tier
    expect(req.tools?.map((t) => t.name)).toEqual([
      'read',
      'write',
      'edit',
      'edit_lines',
      'bash',
      'grep',
      'glob',
      'outline',
      'todo_write',
    ]);

    // transcript persisted
    const sessions = await listSessions(workDir);
    expect(sessions).toHaveLength(1);
    const { entries } = await SessionStore.read((sessions[0] as { path: string }).path);
    const roles = entries.filter((e) => e.t === 'msg').map((e) => (e.t === 'msg' ? e.m.role : ''));
    expect(roles).toEqual(['user', 'assistant']);
  });

  it('executes a read tool roundtrip', async () => {
    await fs.writeFile(path.join(workDir, 'hello.txt'), 'hello world\nsecond line\n');
    const { engine, provider, events } = await makeEngine([
      toolCallStep('read', { path: 'hello.txt' }),
      textStep('file read'),
    ]);
    await engine.handleInput('read the file');
    await engine.dispose();

    const toolEnd = events.find((e) => e.type === 'tool-end');
    expect(toolEnd?.type === 'tool-end' && toolEnd.result.content).toContain('1:hello world');

    // second request carries the tool result back
    const req2 = provider.requests[1] as ChatRequest;
    const last = req2.messages.at(-1);
    expect(last?.role).toBe('toolResult');
    expect(last?.role === 'toolResult' && last.content).toContain('2:second line');
  });

  it('repairs sloppy tool-call JSON and reports it', async () => {
    await fs.writeFile(path.join(workDir, 'hello.txt'), 'hello\n');
    const { engine, events } = await makeEngine([
      toolCallStep('read', '{"path": "hello.txt",}'), // trailing comma
      textStep('done'),
    ]);
    await engine.handleInput('go');
    await engine.dispose();

    const status = events.filter((e) => e.type === 'status');
    expect(status.some((s) => s.type === 'status' && /repaired/.test(s.message))).toBe(true);
    const harness = events.find((e) => e.type === 'harness');
    expect(harness).toMatchObject({ type: 'harness', kind: 'repair', tool: 'read', detail: 'repaired' });
    const toolEnd = events.find((e) => e.type === 'tool-end');
    expect(toolEnd?.type === 'tool-end' && toolEnd.result.isError).toBeFalsy();
  });

  it('emits harness events for loop nudges and stops', async () => {
    await fs.writeFile(path.join(workDir, 'a.txt'), 'x\n');
    const repeated = toolCallStep('read', { path: 'a.txt' });
    const { engine, events } = await makeEngine([repeated, repeated, repeated, repeated, repeated]);
    await engine.handleInput('go');
    await engine.dispose();

    const kinds = events.filter((e) => e.type === 'harness').map((e) => (e.type === 'harness' ? e.kind : ''));
    expect(kinds.filter((k) => k === 'loop-nudge')).toHaveLength(2); // steps 3 and 4
    expect(kinds.filter((k) => k === 'loop-stop')).toHaveLength(1); // step 5 ends the turn
    const turnEnd = events.find((e) => e.type === 'turn-end');
    expect(turnEnd?.type === 'turn-end' && turnEnd.stopReason).toBe('error');
  });

  it('answers unparseable args with an actionable error result', async () => {
    const { engine, provider } = await makeEngine([
      toolCallStep('read', 'utter nonsense, no braces'),
      textStep('recovered'),
    ]);
    await engine.handleInput('go');
    await engine.dispose();

    const req2 = provider.requests[1] as ChatRequest;
    const last = req2.messages.at(-1);
    expect(last?.role === 'toolResult' && last.isError).toBe(true);
    expect(last?.role === 'toolResult' && last.content).toMatch(/Invalid JSON arguments for read/);
    // the parse-error path carries the same schema hint as the validation path
    expect(last?.role === 'toolResult' && last.content).toMatch(/Expected: \{.*path/);
  });

  it('deduplicates identical calls within a parallel step', async () => {
    await fs.writeFile(path.join(workDir, 'a.txt'), 'a\n');
    const parallelProfile = { 'ollama/test-model': { supportsParallelToolCalls: true } };
    const { engine, provider, events } = await makeEngine(
      [
        [
          { type: 'tool-call-start', index: 0, id: 'c0', name: 'read' },
          { type: 'tool-call-delta', index: 0, argsDelta: '{"path":"a.txt"}' },
          { type: 'tool-call-start', index: 1, id: 'c1', name: 'read' },
          { type: 'tool-call-delta', index: 1, argsDelta: '{"path":"a.txt"}' },
          { type: 'done', stopReason: 'tool_use', usage: {} },
        ],
        textStep('done'),
      ],
      { configOverrides: { sessionTitles: false, models: parallelProfile } },
    );
    await engine.handleInput('go');
    await engine.dispose();

    const req2 = provider.requests[1] as ChatRequest;
    const results = req2.messages.filter((m) => m.role === 'toolResult');
    expect(results).toHaveLength(2);
    expect(results[0]?.role === 'toolResult' && results[0].content).toContain('1:a');
    expect(results[1]?.role === 'toolResult' && results[1].content).toMatch(/duplicate of another call/);
    // executed once: only one tool-start for the read
    expect(events.filter((e) => e.type === 'tool-start')).toHaveLength(1);
    expect(events.some((e) => e.type === 'harness' && e.kind === 'dedup' && e.tool === 'read')).toBe(true);
  });

  it('still runs distinct calls in a parallel step', async () => {
    await fs.writeFile(path.join(workDir, 'a.txt'), 'a\n');
    await fs.writeFile(path.join(workDir, 'b.txt'), 'b\n');
    const parallelProfile = { 'ollama/test-model': { supportsParallelToolCalls: true } };
    const { engine, provider } = await makeEngine(
      [
        [
          { type: 'tool-call-start', index: 0, id: 'c0', name: 'read' },
          { type: 'tool-call-delta', index: 0, argsDelta: '{"path":"a.txt"}' },
          { type: 'tool-call-start', index: 1, id: 'c1', name: 'read' },
          { type: 'tool-call-delta', index: 1, argsDelta: '{"path":"b.txt"}' },
          { type: 'done', stopReason: 'tool_use', usage: {} },
        ],
        textStep('done'),
      ],
      { configOverrides: { sessionTitles: false, models: parallelProfile } },
    );
    await engine.handleInput('go');
    await engine.dispose();

    const results = (provider.requests[1] as ChatRequest).messages.filter((m) => m.role === 'toolResult');
    expect(results).toHaveLength(2);
    expect(results[0]?.role === 'toolResult' && results[0].content).toContain('1:a');
    expect(results[1]?.role === 'toolResult' && results[1].content).toContain('1:b');
  });

  it('suggests the closest tool name for unknown tools', async () => {
    const { engine, provider } = await makeEngine([
      toolCallStep('reed', { path: 'x' }),
      textStep('ok'),
    ]);
    await engine.handleInput('go');
    await engine.dispose();

    const last = (provider.requests[1] as ChatRequest).messages.at(-1);
    expect(last?.role === 'toolResult' && last.content).toContain('Did you mean "read"?');
  });

  it('enforces read-before-edit', async () => {
    await fs.writeFile(path.join(workDir, 'guarded.txt'), 'original\n');
    const { engine, provider } = await makeEngine([
      toolCallStep('edit', { path: 'guarded.txt', old_string: 'original', new_string: 'changed' }),
      textStep('ok'),
    ]);
    await engine.handleInput('edit it');
    await engine.dispose();

    const last = (provider.requests[1] as ChatRequest).messages.at(-1);
    expect(last?.role === 'toolResult' && last.isError).toBe(true);
    expect(last?.role === 'toolResult' && last.content).toMatch(/Read guarded.txt first/);
    expect(await fs.readFile(path.join(workDir, 'guarded.txt'), 'utf8')).toBe('original\n');
  });

  it('read → edit → file actually changes', async () => {
    await fs.writeFile(path.join(workDir, 'app.ts'), 'const x = 1;\nconst y = 2;\n');
    const { engine } = await makeEngine([
      toolCallStep('read', { path: 'app.ts' }),
      toolCallStep('edit', { path: 'app.ts', old_string: 'const x = 1;', new_string: 'const x = 42;' }),
      textStep('edited'),
    ]);
    await engine.handleInput('bump x');
    await engine.dispose();

    expect(await fs.readFile(path.join(workDir, 'app.ts'), 'utf8')).toBe('const x = 42;\nconst y = 2;\n');
  });

  it('denies tools when the permission handler says no', async () => {
    const { engine, provider } = await makeEngine(
      [toolCallStep('write', { path: 'newfile.txt', content: 'data' }), textStep('ok')],
      { permissionHandler: async () => ({ behavior: 'deny' }) },
    );
    await engine.handleInput('write it');
    await engine.dispose();

    const last = (provider.requests[1] as ChatRequest).messages.at(-1);
    expect(last?.role === 'toolResult' && last.content).toMatch(/User denied write/);
    await expect(fs.access(path.join(workDir, 'newfile.txt'))).rejects.toThrow();
  });

  it('finalizes a partial assistant message on cancel', async () => {
    const hangingStep = async function* (_req: ChatRequest, signal: AbortSignal) {
      yield { type: 'text', delta: 'partial answer ' } as ProviderEvent;
      await new Promise<void>((_resolve, reject) => {
        if (signal.aborted) return reject(abortError());
        signal.addEventListener('abort', () => reject(abortError()), { once: true });
      });
    };
    const { engine, events } = await makeEngine([hangingStep]);
    const off = engine.on((ev) => {
      if (ev.type === 'text-delta') queueMicrotask(() => engine.cancel());
    });
    await engine.handleInput('long task');
    off();
    await engine.dispose();

    const turnEnd = events.find((e) => e.type === 'turn-end');
    expect(turnEnd?.type === 'turn-end' && turnEnd.stopReason).toBe('aborted');
    const assistant = events.find((e) => e.type === 'assistant');
    expect(assistant?.type === 'assistant' && assistant.message.content).toBe('partial answer ');
    expect(assistant?.type === 'assistant' && assistant.message.stopReason).toBe('aborted');
  });

  it('stops at the step limit with one final no-tools step', async () => {
    await fs.writeFile(path.join(workDir, 'a.txt'), 'x\n');
    const { engine, provider } = await makeEngine(
      [
        toolCallStep('read', { path: 'a.txt' }),
        toolCallStep('read', { path: 'a.txt' }),
        textStep('summary of where we are'),
      ],
      { configOverrides: { sessionTitles: false, maxStepsPerTurn: 2 } },
    );
    await engine.handleInput('loop forever');
    await engine.dispose();

    expect(provider.requests).toHaveLength(3);
    const final = provider.requests[2] as ChatRequest;
    expect(final.tools).toBeUndefined();
    const syntheticNotice = final.messages.findLast((m) => m.role === 'user');
    expect(syntheticNotice?.content).toMatch(/Step limit reached/);
  });

  it('resumes the previous session with full context', async () => {
    const first = await makeEngine([textStep('the answer is 42')]);
    await first.engine.handleInput('remember: my favorite number');
    await first.engine.dispose();

    const second = await makeEngine([textStep('still 42')], { resume: 'latest' });
    await second.engine.handleInput('what was it?');
    await second.engine.dispose();

    const req = second.provider.requests[0] as ChatRequest;
    const roles = req.messages.map((m) => m.role);
    expect(roles).toEqual(['user', 'assistant', 'user']);
    expect(req.messages[0]?.content).toContain('favorite number');
  });

  it('executes only the first call when parallel tool calls are unsupported', async () => {
    await fs.writeFile(path.join(workDir, 'a.txt'), 'a\n');
    const { engine, provider } = await makeEngine([
      [
        { type: 'tool-call-start', index: 0, id: 'c0', name: 'read' },
        { type: 'tool-call-delta', index: 0, argsDelta: '{"path":"a.txt"}' },
        { type: 'tool-call-start', index: 1, id: 'c1', name: 'read' },
        { type: 'tool-call-delta', index: 1, argsDelta: '{"path":"a.txt"}' },
        { type: 'done', stopReason: 'tool_use', usage: {} },
      ],
      textStep('done'),
    ]);
    await engine.handleInput('go');
    await engine.dispose();

    const req2 = provider.requests[1] as ChatRequest;
    const results = req2.messages.filter((m) => m.role === 'toolResult');
    expect(results).toHaveLength(2);
    expect(results[0]?.role === 'toolResult' && results[0].content).toContain('1:a');
    expect(results[1]?.role === 'toolResult' && results[1].content).toMatch(/one tool call per step/);
  });
});
