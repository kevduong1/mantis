import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runChecks } from '../src/engine/checks.js';
import { createEngine, type EngineOptions } from '../src/engine/engine.js';
import type { AgentEvent } from '../src/engine/events.js';
import type { ChatRequest } from '../src/providers/types.js';
import { ScriptedProvider, textStep, toolCallStep, type ScriptStep } from './fakes/scripted-provider.js';

const signal = new AbortController().signal;

let tmp: string;
let workDir: string;

beforeEach(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'mantis-checks-'));
  process.env.MANTIS_HOME = path.join(tmp, '.mantis');
  workDir = path.join(tmp, 'work');
  await fs.mkdir(workDir, { recursive: true });
});

afterEach(async () => {
  delete process.env.MANTIS_HOME;
  await fs.rm(tmp, { recursive: true, force: true });
});

async function makeEngine(steps: ScriptStep[], checks: string[], opts: Partial<EngineOptions> = {}) {
  const provider = new ScriptedProvider(steps);
  const engine = await createEngine({
    cwd: workDir,
    model: 'ollama/test-model',
    adapterFactory: () => provider,
    permissionHandler: async () => ({ behavior: 'allow' }),
    configOverrides: { sessionTitles: false, checks, orientation: { autoOrient: false } },
    ...opts,
  });
  const events: AgentEvent[] = [];
  engine.on((ev) => events.push(ev));
  return { engine, provider, events };
}

describe('runChecks', () => {
  it('captures pass/fail and output per command', async () => {
    const results = await runChecks(workDir, ['echo hello', 'echo oops >&2; exit 1'], signal);
    expect(results).toHaveLength(2);
    expect(results[0]).toMatchObject({ cmd: 'echo hello', ok: true });
    expect(results[0]?.output).toContain('hello');
    expect(results[1]).toMatchObject({ ok: false });
    expect(results[1]?.output).toContain('oops');
  });

  it('honors a per-command timeout and keeps output produced before the kill', async () => {
    const started = Date.now();
    const results = await runChecks(workDir, [{ cmd: 'echo started; sleep 30', timeoutMs: 300 }], signal);
    expect(Date.now() - started).toBeLessThan(5000);
    expect(results[0]).toMatchObject({ ok: false });
    expect(results[0]?.output).toContain('started');
    expect(results[0]?.output).toContain('timed out after 0.3s');
  });

  it('accepts mixed string and object entries', async () => {
    const results = await runChecks(workDir, ['echo a', { cmd: 'echo b' }], signal);
    expect(results.map((r) => r.ok)).toEqual([true, true]);
    expect(results[1]?.cmd).toBe('echo b');
  });
});

describe('post-edit check loop', () => {
  it('feeds failures back and lets the model fix them', async () => {
    const { engine, provider, events } = await makeEngine(
      [
        toolCallStep('write', { path: 'a.txt', content: 'hello' }),
        textStep('done'), // finish attempt 1 → check fails
        toolCallStep('write', { path: 'fixed.txt', content: 'ok' }),
        textStep('done for real'), // finish attempt 2 → check passes
      ],
      ['test -f fixed.txt'],
    );
    await engine.handleInput('write the files');
    await engine.dispose();

    const warn = events.find((e) => e.type === 'status' && e.message.includes('post-edit check failed'));
    expect(warn).toBeTruthy();

    // the failure detail reached the model as a synthetic message
    const lastReq = provider.requests.at(-1) as ChatRequest;
    const checkMsg = lastReq.messages.find((m) => m.role === 'user' && m.content.includes('[post-edit check failed: test -f fixed.txt]'));
    expect(checkMsg?.content).toContain('Fix these before finishing.');

    const turnEnd = events.find((e) => e.type === 'turn-end');
    expect(turnEnd?.type === 'turn-end' && turnEnd.stopReason).toBe('stop');
  });

  it('skips checks on turns that made no edits', async () => {
    const { engine, provider, events } = await makeEngine([textStep('just chatting')], ['false']);
    await engine.handleInput('hi');
    await engine.dispose();
    expect(provider.requests).toHaveLength(1); // a failing check would have forced a second step
    expect(events.some((e) => e.type === 'status' && e.message.includes('post-edit check'))).toBe(false);
  });

  it('stops after the round cap on persistently failing checks', async () => {
    const { engine, provider, events } = await makeEngine(
      [
        toolCallStep('write', { path: 'a.txt', content: 'x' }),
        textStep('done'), // round 1
        textStep('still done'), // round 2
        textStep('giving my answer'), // past the cap → finishes
      ],
      ['false'],
    );
    await engine.handleInput('write it');
    await engine.dispose();

    expect(provider.requests).toHaveLength(4);
    const checkMsgs = (provider.requests.at(-1) as ChatRequest).messages.filter(
      (m) => m.role === 'user' && m.content.includes('[post-edit check failed'),
    );
    expect(checkMsgs).toHaveLength(2);
    const turnEnd = events.find((e) => e.type === 'turn-end');
    expect(turnEnd?.type === 'turn-end' && turnEnd.stopReason).toBe('stop');
  });
});
