import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createEngine, type EngineOptions } from '../src/engine/engine.js';
import type { AgentEvent, PermissionRequest } from '../src/engine/events.js';
import { planPath } from '../src/session/paths.js';
import type { ChatRequest } from '../src/providers/types.js';
import { ScriptedProvider, textStep, toolCallStep, type ScriptStep } from './fakes/scripted-provider.js';

let tmp: string;
let workDir: string;

beforeEach(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'mantis-plan-'));
  process.env.MANTIS_HOME = path.join(tmp, '.mantis');
  workDir = path.join(tmp, 'work');
  await fs.mkdir(workDir, { recursive: true });
});

afterEach(async () => {
  delete process.env.MANTIS_HOME;
  await fs.rm(tmp, { recursive: true, force: true });
});

const PLAN_TEXT =
  '# Plan\n\n1. Read the config loader.\n2. Add the new field to the schema.\n3. Write tests for the merge order.';

async function makeEngine(
  steps: ScriptStep[],
  onPermission: (req: PermissionRequest) => { behavior: 'allow' | 'deny'; remember?: boolean },
  opts: Partial<EngineOptions> = {},
) {
  const provider = new ScriptedProvider(steps);
  const requests: PermissionRequest[] = [];
  const engine = await createEngine({
    cwd: workDir,
    model: 'ollama/test-model',
    mode: 'plan',
    adapterFactory: () => provider,
    permissionHandler: async (req) => {
      requests.push(req);
      return onPermission(req);
    },
    configOverrides: { sessionTitles: false },
    ...opts,
  });
  const events: AgentEvent[] = [];
  engine.on((ev) => events.push(ev));
  return { engine, provider, events, permissionRequests: requests };
}

describe('plan mode', () => {
  it('exposes only read-only tools plus exit_plan_mode', async () => {
    const { engine, provider } = await makeEngine([textStep('looking around')], () => ({ behavior: 'allow' }));
    await engine.handleInput('plan something');
    await engine.dispose();

    const req = provider.requests[0] as ChatRequest;
    const names = req.tools?.map((t) => t.name) ?? [];
    expect(names).toContain('read');
    expect(names).toContain('grep');
    expect(names).toContain('exit_plan_mode');
    expect(names).not.toContain('write');
    expect(names).not.toContain('edit');
    expect(req.system).toContain('Plan mode is ON');
  });

  it('hard-denies write attempts without asking', async () => {
    const { engine, provider, permissionRequests } = await makeEngine(
      [toolCallStep('write', { path: 'x.txt', content: 'data' }), textStep('ok')],
      () => ({ behavior: 'allow' }),
    );
    await engine.handleInput('try to write');
    await engine.dispose();

    expect(permissionRequests).toHaveLength(0); // no dialog — deterministic block
    const last = (provider.requests[1] as ChatRequest).messages.at(-1);
    expect(last?.role === 'toolResult' && last.content).toContain('plan mode');
    await expect(fs.access(path.join(workDir, 'x.txt'))).rejects.toThrow();
  });

  it('approval restores the previous mode and persists the plan file', async () => {
    const { engine, events, permissionRequests } = await makeEngine(
      [toolCallStep('exit_plan_mode', { plan: PLAN_TEXT }), textStep('implementing now')],
      (req) => ({ behavior: req.kind === 'plan' ? 'allow' : 'deny' }),
      { mode: undefined }, // start in default ask, then /plan in
    );

    await engine.handleInput('/plan');
    expect(engine.state().mode).toBe('plan');
    await engine.handleInput('make a plan');
    await engine.dispose();

    expect(permissionRequests.some((r) => r.kind === 'plan' && r.detail === PLAN_TEXT)).toBe(true);
    expect(engine.state().mode).toBe('ask'); // restored
    const planFile = planPath(workDir, engine.sessionId);
    expect(await fs.readFile(planFile, 'utf8')).toBe(PLAN_TEXT);
    expect(events.some((e) => e.type === 'plan' && e.phase === 'approved')).toBe(true);
  });

  it('approve+auto switches to auto mode', async () => {
    const { engine } = await makeEngine(
      [toolCallStep('exit_plan_mode', { plan: PLAN_TEXT }), textStep('going')],
      (req) => (req.kind === 'plan' ? { behavior: 'allow', remember: true } : { behavior: 'deny' }),
    );
    await engine.handleInput('plan it');
    await engine.dispose();
    expect(engine.state().mode).toBe('auto');
  });

  it('rejection keeps plan mode and tells the model', async () => {
    const { engine, provider, events } = await makeEngine(
      [toolCallStep('exit_plan_mode', { plan: PLAN_TEXT }), textStep('revising the plan')],
      () => ({ behavior: 'deny' }),
    );
    await engine.handleInput('plan it');
    await engine.dispose();

    expect(engine.state().mode).toBe('plan');
    const last = (provider.requests[1] as ChatRequest).messages.at(-1);
    expect(last?.role === 'toolResult' && last.content).toContain('not approved');
    expect(events.some((e) => e.type === 'plan' && e.phase === 'rejected')).toBe(true);
  });

  it('rejects too-short plans before raising the dialog', async () => {
    const { engine, provider, permissionRequests } = await makeEngine(
      [toolCallStep('exit_plan_mode', { plan: 'do stuff' }), textStep('ok')],
      () => ({ behavior: 'allow' }),
    );
    await engine.handleInput('plan');
    await engine.dispose();
    expect(permissionRequests).toHaveLength(0);
    const last = (provider.requests[1] as ChatRequest).messages.at(-1);
    expect(last?.role === 'toolResult' && last.content).toContain('too short');
  });
});

describe('/resume command', () => {
  it('switches sessions in place', async () => {
    const first = await makeEngine([textStep('answer one')], () => ({ behavior: 'allow' }), { mode: undefined });
    await first.engine.handleInput('remember the magic word: xyzzy');
    const firstId = first.engine.sessionId;
    await first.engine.dispose();

    const second = await makeEngine([textStep('fresh'), textStep('resumed answer')], () => ({ behavior: 'allow' }), {
      mode: undefined,
    });
    await second.engine.handleInput('unrelated');
    expect(second.engine.sessionId).not.toBe(firstId);

    await second.engine.handleInput(`/resume ${firstId}`);
    expect(second.engine.sessionId).toBe(firstId);
    expect(second.engine.stateRef.messages[0]?.content).toContain('xyzzy');
    await second.engine.dispose();
  });
});
