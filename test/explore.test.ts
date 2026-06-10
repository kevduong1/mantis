import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createEngine, type EngineOptions } from '../src/engine/engine.js';
import type { AgentEvent } from '../src/engine/events.js';
import { loadAgentDefs } from '../src/orchestration/agent-defs.js';
import type { ChatRequest } from '../src/providers/types.js';
import { ScriptedProvider, textStep, toolCallStep, type ScriptStep } from './fakes/scripted-provider.js';

let tmp: string;
let workDir: string;

beforeEach(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'mantis-explore-'));
  process.env.MANTIS_HOME = path.join(tmp, '.mantis');
  workDir = path.join(tmp, 'work');
  await fs.mkdir(workDir, { recursive: true });
  await fs.writeFile(path.join(workDir, 'stats.ts'), 'export function median(xs: number[]) {\n  return xs[0];\n}\n');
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

const LOCATOR_DIGEST = 'stats.ts:1 — median is defined here';
const READER_DIGEST = 'ANSWER: median returns the first element without sorting.\nEVIDENCE:\n- stats.ts:1-3 — return xs[0]';

describe('/explore', () => {
  it('runs locator then code-reader and injects a context pack', async () => {
    const { engine, provider, events } = await makeEngine([
      textStep(LOCATOR_DIGEST), // locator child turn
      textStep(READER_DIGEST), // code-reader child turn
      textStep('on it'), // follow-up main turn
    ]);

    await engine.handleInput('/explore where is the median bug?');

    // locator child: scoped toolset, question as the prompt
    const locatorReq = provider.requests[0] as ChatRequest;
    expect(locatorReq.tools?.map((t) => t.name)).toEqual(['grep', 'glob', 'outline']);
    expect(locatorReq.system).toContain('Locate the files');
    expect(locatorReq.messages[0]?.content).toBe('where is the median bug?');

    // code-reader child: fed the locator digest
    const readerReq = provider.requests[1] as ChatRequest;
    expect(readerReq.tools?.map((t) => t.name)).toEqual(['read', 'grep', 'glob', 'outline']);
    expect(readerReq.messages[0]?.content).toContain('Start from these locations');
    expect(readerReq.messages[0]?.content).toContain(LOCATOR_DIGEST);

    // user feedback
    const result = events.find((e) => e.type === 'command-result');
    expect(result?.type === 'command-result' && result.result.kind === 'message' && result.result.text).toContain(
      'context pack ready',
    );

    // the pack precedes the next user prompt
    await engine.handleInput('go');
    await engine.dispose();
    const mainReq = provider.requests[2] as ChatRequest;
    const pack = mainReq.messages.at(-2);
    expect(pack?.role).toBe('user');
    expect(pack?.content).toContain('[context pack for: where is the median bug?]');
    expect(pack?.content).toContain('LOCATIONS:');
    expect(pack?.content).toContain(LOCATOR_DIGEST);
    expect(pack?.content).toContain('FINDINGS:');
    expect(pack?.content).toContain('ANSWER: median returns the first element');
    expect(pack?.content).toContain('verify before editing');
    expect(mainReq.messages.at(-1)?.content).toBe('go');
  });

  it('warns on a missing question', async () => {
    const { engine, events } = await makeEngine([]);
    await engine.handleInput('/explore');
    await engine.dispose();
    const result = events.find((e) => e.type === 'command-result');
    expect(result?.type === 'command-result' && result.result.kind === 'message' && result.result.text).toContain(
      'usage: /explore',
    );
  });

  it('subagent events stay wrapped for the TUI', async () => {
    const { engine, events } = await makeEngine([textStep(LOCATOR_DIGEST), textStep(READER_DIGEST)]);
    await engine.handleInput('/explore find stuff');
    await engine.dispose();
    const wrapped = events.filter((e) => e.type === 'subagent');
    expect(wrapped.length).toBeGreaterThan(0);
    expect(wrapped.every((e) => e.type === 'subagent' && e.parentCallId === 'explore')).toBe(true);
  });
});

describe('agent result caps', () => {
  it('caps a rambling locator report at its resultCap', async () => {
    const huge = 'finding line\n'.repeat(2000); // far over the 1000-token locator cap
    const { engine, events } = await makeEngine(
      [
        toolCallStep('task', { description: 'find files', prompt: 'find it', agent: 'locator' }),
        textStep(huge), // locator child
        textStep('done'), // parent wrap-up
      ],
      { configOverrides: { sessionTitles: false, models: { 'ollama/test-model': { toolProfile: 'full' } } } },
    );
    await engine.handleInput('locate things');
    await engine.dispose();

    const taskEnd = events.find((e) => e.type === 'tool-end' && e.result.toolName === 'task');
    expect(taskEnd?.type === 'tool-end' && taskEnd.result.content).toContain('[report truncated]');
    // 1000-token cap ≈ 4000 chars (+ truncation note and stats line)
    expect(taskEnd?.type === 'tool-end' && taskEnd.result.content.length).toBeLessThan(4600);
  });

  it('loads result_cap from custom agent frontmatter', async () => {
    const agentsDir = path.join(tmp, '.mantis', 'agents');
    await fs.mkdir(agentsDir, { recursive: true });
    await fs.writeFile(
      path.join(agentsDir, 'tiny-scout.md'),
      '---\ndescription: tiny scout\ntools: read, grep\nresult_cap: 800\n---\nFind things fast.\n',
    );
    const defs = await loadAgentDefs(workDir);
    const def = defs.get('tiny-scout');
    expect(def?.resultCap).toBe(800);
    expect(def?.tools).toEqual(['read', 'grep']);
  });
});
