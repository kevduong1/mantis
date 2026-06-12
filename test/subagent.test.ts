import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createEngine, type EngineOptions } from '../src/engine/engine.js';
import type { AgentEvent } from '../src/engine/events.js';
import { listSessions } from '../src/session/list.js';
import { Semaphore, sleep } from '../src/util/async.js';
import type { ChatRequest } from '../src/providers/types.js';
import { ScriptedProvider, textStep, toolCallStep, type ScriptStep } from './fakes/scripted-provider.js';

let tmp: string;
let workDir: string;

beforeEach(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'mantis-sub-'));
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
    configOverrides: {
      sessionTitles: false,
      // the 32k default resolves to the "core" tier — task needs "full"
      models: { 'ollama/test-model': { toolProfile: 'full' } },
    },
    ...opts,
  });
  const events: AgentEvent[] = [];
  engine.on((ev) => events.push(ev));
  return { engine, provider, events };
}

describe('subagents', () => {
  it('runs a task tool roundtrip with a fresh-context child', async () => {
    await fs.writeFile(path.join(workDir, 'notes.txt'), 'the secret is 42\n');
    const { engine, provider, events } = await makeEngine([
      // parent step 1: spawn the agent
      toolCallStep('task', {
        description: 'find the secret',
        prompt: 'Read notes.txt and report the secret.',
        agent: 'explorer',
      }),
      // child step 1: read
      toolCallStep('read', { path: 'notes.txt' }),
      // child step 2: final report
      textStep('The secret is 42, found in notes.txt.'),
      // parent step 2: use the report
      textStep('Done — the subagent found it.'),
    ]);
    await engine.handleInput('use an agent to find the secret');
    await engine.dispose();

    // child request: fresh context (just the task prompt), explorer toolset
    const childReq = provider.requests[1] as ChatRequest;
    expect(childReq.messages).toHaveLength(1);
    expect(childReq.messages[0]?.content).toContain('Read notes.txt');
    expect(childReq.system).toContain('subagent');
    const childTools = childReq.tools?.map((t) => t.name) ?? [];
    expect(childTools).toEqual(['read', 'grep', 'glob', 'outline']); // explorer allowlist
    expect(childTools).not.toContain('task');

    // parent gets the capped report + stats line
    const parentReq2 = provider.requests[3] as ChatRequest;
    const result = parentReq2.messages.at(-1);
    expect(result?.role === 'toolResult' && result.content).toContain('The secret is 42');
    expect(result?.role === 'toolResult' && result.content).toMatch(/\[agent explorer\/[a-z0-9]+ done: \d+ steps/);
    // the child transcript is addressable for introspection
    expect(result?.role === 'toolResult' && result.content).toMatch(/session \S+\]/);

    // wrapped child events surfaced
    expect(events.some((e) => e.type === 'subagent' && e.event.type === 'tool-end')).toBe(true);

    // child session hidden from the picker
    const sessions = await listSessions(workDir);
    expect(sessions).toHaveLength(1);
  });

  it('rejects unknown agent types with the available list', async () => {
    const { engine, provider } = await makeEngine([
      toolCallStep('task', { description: 'x', prompt: 'y', agent: 'nonexistent' }),
      textStep('ok'),
    ]);
    await engine.handleInput('go');
    await engine.dispose();
    const result = (provider.requests[1] as ChatRequest).messages.at(-1);
    expect(result?.role === 'toolResult' && result.isError).toBe(true);
    expect(result?.role === 'toolResult' && result.content).toContain('general');
    expect(result?.role === 'toolResult' && result.content).toContain('explorer');
  });

  it('reports the child session and last tool error when the agent produces no report', async () => {
    const { engine, provider } = await makeEngine([
      // parent step 1: spawn the agent
      toolCallStep('task', { description: 'doomed', prompt: 'read a file that is not there', agent: 'explorer' }),
      // child step 1: failing read
      toolCallStep('read', { path: 'missing.txt' }),
      // child step 2: gives up silently (no report text)
      textStep(''),
      // parent step 2: reacts to the failure
      textStep('parent done'),
    ]);
    await engine.handleInput('go');
    await engine.dispose();

    const result = (provider.requests[3] as ChatRequest).messages.at(-1);
    expect(result?.role === 'toolResult' && result.isError).toBe(true);
    expect(result?.role === 'toolResult' && result.content).toMatch(/last tool error — read:/);
    expect(result?.role === 'toolResult' && result.content).toMatch(/inspect with \/resume \S+/);
  });

  it('children cannot spawn (task tool excluded from child registry)', async () => {
    const { engine, provider } = await makeEngine([
      toolCallStep('task', { description: 'outer', prompt: 'spawn another agent', agent: 'general' }),
      // child tries to call task
      toolCallStep('task', { description: 'inner', prompt: 'nested' }),
      textStep('child gives up and reports'),
      textStep('parent done'),
    ]);
    await engine.handleInput('go');
    await engine.dispose();

    // child's second request carries an error result for the nested task call
    const childReq2 = provider.requests[2] as ChatRequest;
    const nested = childReq2.messages.at(-1);
    expect(nested?.role === 'toolResult' && nested.isError).toBe(true);
    expect(nested?.role === 'toolResult' && nested.content).toMatch(/Unknown tool "task"/);
  });
});

describe('Semaphore', () => {
  it('limits concurrency and preserves FIFO order', async () => {
    const sem = new Semaphore(2);
    const log: string[] = [];
    let active = 0;
    let peak = 0;

    const job = async (name: string): Promise<void> => {
      const release = await sem.acquire();
      active++;
      peak = Math.max(peak, active);
      log.push(`start ${name}`);
      await sleep(10);
      active--;
      release();
    };

    await Promise.all(['a', 'b', 'c', 'd', 'e'].map(job));
    expect(peak).toBe(2);
    expect(log.slice(0, 2)).toEqual(['start a', 'start b']);
  });

  it('setPermits releases waiters when raised', async () => {
    const sem = new Semaphore(1);
    const r1 = await sem.acquire();
    let secondStarted = false;
    const second = sem.acquire().then((release) => {
      secondStarted = true;
      release();
    });
    await sleep(5);
    expect(secondStarted).toBe(false);
    sem.setPermits(2);
    await second;
    expect(secondStarted).toBe(true);
    r1();
  });
});
