import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { TokenLedger, messageTokens } from '../src/compaction/ledger.js';
import { extractSummary } from '../src/compaction/prompt.js';
import { pruneToolResults } from '../src/compaction/prune.js';
import { createEngine, type EngineOptions } from '../src/engine/engine.js';
import type { AgentEvent } from '../src/engine/events.js';
import type { Message } from '../src/engine/messages.js';
import type { ChatRequest } from '../src/providers/types.js';
import { ScriptedProvider, textStep, toolCallStep, type ScriptStep } from './fakes/scripted-provider.js';

let tmp: string;
let workDir: string;

beforeEach(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'mantis-compact-'));
  process.env.MANTIS_HOME = path.join(tmp, '.mantis');
  workDir = path.join(tmp, 'work');
  await fs.mkdir(workDir, { recursive: true });
});

afterEach(async () => {
  delete process.env.MANTIS_HOME;
  await fs.rm(tmp, { recursive: true, force: true });
});

describe('TokenLedger', () => {
  const msg = (content: string): Message => ({ role: 'user', content });

  it('uses the API anchor plus a delta estimate', () => {
    const ledger = new TokenLedger();
    const messages = [msg('a'.repeat(400)), msg('b'.repeat(400))];
    ledger.record({ promptTokens: 1000 }, 2);
    // no new messages → exactly the anchor
    expect(ledger.estimate(messages, 500, 900)).toBe(1000);
    // one new message → anchor + its estimate
    messages.push(msg('c'.repeat(400)));
    expect(ledger.estimate(messages, 500, 900)).toBe(1000 + messageTokens(messages[2] as Message));
  });

  it('falls back to a padded full estimate without an anchor', () => {
    const ledger = new TokenLedger();
    const messages = [msg('a'.repeat(4000))];
    const est = ledger.estimate(messages, 500, 900);
    expect(est).toBeGreaterThan(1000 + 500 + 900 - 1);
    expect(est).toBe(Math.round((500 + 900 + messageTokens(messages[0] as Message)) * 1.1));
  });

  it('reset() drops the anchor (post-compaction)', () => {
    const ledger = new TokenLedger();
    ledger.record({ promptTokens: 99_999 }, 1);
    ledger.reset();
    expect(ledger.hasAnchor).toBe(false);
  });
});

describe('pruneToolResults', () => {
  function toolExchange(id: string, toolName: string, pathArg: string, resultContent: string): Message[] {
    return [
      {
        role: 'assistant',
        content: '',
        toolCalls: [{ id, name: toolName, args: { path: pathArg }, rawArgs: '{}' }],
      },
      { role: 'toolResult', toolCallId: id, toolName, content: resultContent },
    ];
  }
  const bigContent = Array.from({ length: 100 }, (_, i) => `content line number ${i}`).join('\n');

  it('prunes old large results but protects the recent tail', () => {
    const messages: Message[] = [
      { role: 'user', content: 'go' },
      ...toolExchange('c1', 'grep', '.', bigContent),
      ...toolExchange('c2', 'read', 'b.ts', bigContent),
      { role: 'assistant', content: 'done' },
    ];
    const result = pruneToolResults(messages, { keepLast: 3 });
    expect(result.prunedCount).toBe(1); // c1 pruned; c2 inside keepLast window
    const pruned = messages[2];
    expect(pruned?.role === 'toolResult' && pruned.content).toContain('[pruned');
    expect(pruned?.role === 'toolResult' && pruned.meta?.pruned).toBe(true);
    expect(result.tokensSaved).toBeGreaterThan(0);
  });

  it('protects the last read of a file that was later edited (evidence)', () => {
    const messages: Message[] = [
      { role: 'user', content: 'go' },
      ...toolExchange('c1', 'read', 'src/a.ts', bigContent),
      ...toolExchange('c2', 'grep', '.', bigContent),
      {
        role: 'assistant',
        content: '',
        toolCalls: [{ id: 'c3', name: 'edit', args: { path: 'src/a.ts', old_string: 'x', new_string: 'y' }, rawArgs: '{}' }],
      },
      { role: 'toolResult', toolCallId: 'c3', toolName: 'edit', content: 'Edited src/a.ts' },
      // padding so the protected window doesn't cover the early messages
      { role: 'user', content: 'next' },
      { role: 'assistant', content: 'ok' },
      { role: 'user', content: 'more' },
      { role: 'assistant', content: 'ok' },
    ];
    pruneToolResults(messages, { keepLast: 4 });
    const readResult = messages[2];
    const grepResult = messages[4];
    expect(readResult?.role === 'toolResult' && readResult.content).toBe(bigContent); // protected evidence
    expect(grepResult?.role === 'toolResult' && grepResult.content).toContain('[pruned');
  });

  it('is idempotent', () => {
    const messages: Message[] = [
      { role: 'user', content: 'go' },
      ...toolExchange('c1', 'grep', '.', bigContent),
      { role: 'user', content: 'a' },
      { role: 'assistant', content: 'b' },
      { role: 'user', content: 'c' },
    ];
    const first = pruneToolResults(messages, { keepLast: 3 });
    const second = pruneToolResults(messages, { keepLast: 3 });
    expect(first.prunedCount).toBe(1);
    expect(second.prunedCount).toBe(0);
  });
});

describe('extractSummary', () => {
  it('pulls the <summary> body and drops <analysis>', () => {
    const text = '<analysis>thinking…</analysis>\n<summary>1. Goal — fix the bug</summary>';
    expect(extractSummary(text)).toBe('1. Goal — fix the bug');
  });
  it('tolerates a missing closing tag', () => {
    expect(extractSummary('<summary>partial output')).toBe('partial output');
  });
  it('falls back to stripping analysis when no summary tag exists', () => {
    expect(extractSummary('<analysis>x</analysis>just text')).toBe('just text');
  });
});

// ---- end-to-end through the engine -------------------------------------------

async function makeEngine(steps: ScriptStep[], opts: Partial<EngineOptions> = {}) {
  const provider = new ScriptedProvider(steps);
  const engine = await createEngine({
    cwd: workDir,
    model: 'ollama/test-model',
    adapterFactory: () => provider,
    permissionHandler: async () => ({ behavior: 'allow' }),
    configOverrides: { sessionTitles: false, ...(opts.configOverrides ?? {}) },
    ...opts,
  });
  const events: AgentEvent[] = [];
  engine.on((ev) => events.push(ev));
  return { engine, provider, events };
}

const GOOD_SUMMARY =
  '<analysis>notes</analysis><summary>1. Goal — the user asked to inspect files and keep working on the demo task. ' +
  '2. Progress — read big.txt twice and confirmed contents. 3. Files — big.txt (large fixture). ' +
  '4. Errors & fixes — none so far. 5. Next step — continue answering the user.</summary>';

describe('auto-compaction end to end', () => {
  it('summarizes when over the trigger and continues with the compacted context', async () => {
    await fs.writeFile(path.join(workDir, 'big.txt'), 'x'.repeat(120) + '\n');
    const tiny = {
      'ollama/test-model': {
        contextWindow: 3000,
        maxOutputTokens: 500,
        limits: { toolResultTokens: 1500 },
      },
    };
    const { engine, provider, events } = await makeEngine(
      [
        // turn 1: a tool call + long text reply, reporting big prompt usage
        toolCallStep('read', { path: 'big.txt' }),
        [
          { type: 'text', delta: 'long reply '.repeat(40) },
          { type: 'done', stopReason: 'stop', usage: { promptTokens: 2400, completionTokens: 200 } },
        ],
        // turn 2 beforeStep → over trigger (2400/2500) → summarization request
        [{ type: 'text', delta: GOOD_SUMMARY }, { type: 'done', stopReason: 'stop', usage: {} }],
        // then the actual turn-2 step
        textStep('continuing after compaction'),
      ],
      {
        configOverrides: {
          sessionTitles: false,
          models: tiny,
          compaction: { keepLastMessages: 2 },
        },
      },
    );

    await engine.handleInput('read the big file');
    await engine.handleInput('keep going');
    await engine.dispose();

    const compactions = events.filter((e) => e.type === 'compaction');
    expect(compactions.some((c) => c.type === 'compaction' && c.phase === 'end' && c.kind === 'auto')).toBe(true);

    // the start event carries the decision rationale: ratio vs the threshold it crossed
    const start = compactions.find((c) => c.type === 'compaction' && c.phase === 'start' && c.kind === 'auto');
    expect(start?.type === 'compaction' && start.ratio).toBeGreaterThan(0.85);
    expect(start?.type === 'compaction' && start.threshold).toBeGreaterThan(0);

    // The post-compaction request starts from the summary message.
    const lastReq = provider.requests[provider.requests.length - 1] as ChatRequest;
    const first = lastReq.messages[0];
    expect(first?.role).toBe('user');
    expect(first?.content).toContain('compacted conversation');
    expect(first?.content).toContain('Goal');
    // and it still ends with the new user input
    expect(lastReq.messages.at(-1)?.content).toBe('keep going');
  });

  it('resumes across a compaction boundary with the same live context', async () => {
    await fs.writeFile(path.join(workDir, 'big.txt'), 'x'.repeat(120) + '\n');
    const tiny = {
      'ollama/test-model': { contextWindow: 3000, maxOutputTokens: 500 },
    };
    const first = await makeEngine(
      [
        toolCallStep('read', { path: 'big.txt' }),
        [
          { type: 'text', delta: 'reply' },
          { type: 'done', stopReason: 'stop', usage: { promptTokens: 2400, completionTokens: 50 } },
        ],
        [{ type: 'text', delta: GOOD_SUMMARY }, { type: 'done', stopReason: 'stop', usage: {} }],
        textStep('post compact answer'),
      ],
      { configOverrides: { sessionTitles: false, models: tiny } },
    );
    await first.engine.handleInput('read the big file');
    await first.engine.handleInput('keep going');
    const liveBefore = first.engine.stateRef.messages.map((m) => `${m.role}:${m.content.slice(0, 40)}`);
    await first.engine.dispose();

    const second = await makeEngine([textStep('hello again')], {
      resume: 'latest',
      configOverrides: { sessionTitles: false, models: tiny },
    });
    const liveAfter = second.engine.stateRef.messages.map((m) => `${m.role}:${m.content.slice(0, 40)}`);
    expect(liveAfter).toEqual(liveBefore);
    await second.engine.dispose();
  });

  it('manual /compact works and reports', async () => {
    const { engine, events } = await makeEngine([
      textStep('some progress on the task happening here'),
      [{ type: 'text', delta: GOOD_SUMMARY }, { type: 'done', stopReason: 'stop', usage: {} }],
    ]);
    await engine.handleInput('do something');
    await engine.handleInput('/compact focus on the file changes');
    await engine.dispose();

    const results = events.filter((e) => e.type === 'command-result');
    expect(
      results.some((r) => r.type === 'command-result' && r.result.kind === 'message' && /compacted/.test(r.result.text)),
    ).toBe(true);
    expect(engine.stateRef.messages[0]?.content).toContain('compacted conversation');
  });

  it('counts a no-shrink summarize toward the breaker instead of resetting it', async () => {
    // 300 long lines: the kept tail alone stays over the trigger after a
    // "successful" summarize, which previously re-fired every step forever.
    await fs.writeFile(
      path.join(workDir, 'big.txt'),
      Array.from({ length: 300 }, (_, i) => `line ${i} ${'y'.repeat(40)}`).join('\n'),
    );
    const tiny = {
      'ollama/test-model': {
        contextWindow: 3000,
        maxOutputTokens: 500,
        limits: { toolResultTokens: 1500 },
      },
    };
    const { engine, events } = await makeEngine(
      [
        toolCallStep('read', { path: 'big.txt' }),
        [
          { type: 'text', delta: 't1' },
          { type: 'done', stopReason: 'stop', usage: { promptTokens: 2400, completionTokens: 20 } },
        ],
        [{ type: 'text', delta: GOOD_SUMMARY }, { type: 'done', stopReason: 'stop', usage: {} }],
        textStep('t2'),
      ],
      {
        // keepLastMessages so large that the huge toolResult survives verbatim
        configOverrides: { sessionTitles: false, models: tiny, compaction: { keepLastMessages: 20 } },
      },
    );

    await engine.handleInput('read the big file');
    await engine.handleInput('keep going');
    await engine.dispose();

    expect(events.some((e) => e.type === 'compaction' && e.phase === 'end' && e.kind === 'auto')).toBe(true);
    expect(events.some((e) => e.type === 'status' && /freed too little/.test(e.message))).toBe(true);
  });

  it('warns once when compaction.model fails to resolve', async () => {
    const provider = new ScriptedProvider([
      textStep('some progress on the task happening here in detail'),
      [{ type: 'text', delta: GOOD_SUMMARY }, { type: 'done', stopReason: 'stop', usage: {} }],
    ]);
    const engine = await createEngine({
      cwd: workDir,
      model: 'ollama/test-model',
      adapterFactory: (id) => (id === 'ollama' ? provider : null),
      permissionHandler: async () => ({ behavior: 'allow' }),
      configOverrides: {
        sessionTitles: false,
        providers: { broken: { type: 'openai-compat' } }, // no baseUrl → resolve fails
        compaction: { model: 'broken/sum' },
      },
    });
    const events: AgentEvent[] = [];
    engine.on((ev) => events.push(ev));
    await engine.handleInput('do something');
    await engine.handleInput('/compact');
    await engine.dispose();

    const warns = events.filter(
      (e) => e.type === 'status' && /compaction\.model "broken\/sum" failed to resolve/.test(e.message),
    );
    expect(warns).toHaveLength(1);
    // falls back to the session model and still compacts
    expect(engine.stateRef.messages[0]?.content).toContain('compacted conversation');
  });

  it('fails fast when the summarizer context window is smaller than the conversation', async () => {
    const models = {
      'ollama/test-model': { contextWindow: 32_768, maxOutputTokens: 4096 },
      'ollama/tiny-sum': { contextWindow: 100, maxOutputTokens: 50 },
    };
    const { engine, events } = await makeEngine(
      [textStep('reply')],
      { configOverrides: { sessionTitles: false, models, compaction: { model: 'ollama/tiny-sum' } } },
    );
    await engine.handleInput('x '.repeat(2000)); // ~1000 tokens of conversation
    await expect(engine.compact()).rejects.toThrow(/context window \(100\) is smaller/);
    await engine.dispose();

    expect(
      events.some(
        (e) => e.type === 'compaction' && e.phase === 'failed' && /smaller than/.test(e.error ?? ''),
      ),
    ).toBe(true);
  });

  it('trips the circuit breaker after repeated bad summaries', async () => {
    await fs.writeFile(path.join(workDir, 'big.txt'), 'x'.repeat(120) + '\n');
    const tiny = { 'ollama/test-model': { contextWindow: 3000, maxOutputTokens: 500 } };
    const badSummary = [
      { type: 'text', delta: '<summary>too short</summary>' },
      { type: 'done', stopReason: 'stop', usage: {} },
    ] as ScriptStep;
    // Turn steps keep reporting near-full prompts so every turn re-triggers.
    const bigUsageText = (text: string): ScriptStep => [
      { type: 'text', delta: text },
      { type: 'done', stopReason: 'stop', usage: { promptTokens: 2400, completionTokens: 20 } },
    ];

    const { engine, events } = await makeEngine(
      [
        toolCallStep('read', { path: 'big.txt' }),
        bigUsageText('t1'),
        badSummary, // turn 2 beforeStep attempt 1
        bigUsageText('t2'),
        badSummary, // turn 3 attempt 2
        bigUsageText('t3'),
        badSummary, // turn 4 attempt 3 → breaker trips
        bigUsageText('t4'),
        bigUsageText('t5'), // turn 5: no more summarization attempts
      ],
      { configOverrides: { sessionTitles: false, models: tiny } },
    );

    await engine.handleInput('one');
    await engine.handleInput('two');
    await engine.handleInput('three');
    await engine.handleInput('four');
    await engine.handleInput('five');
    await engine.dispose();

    const failures = events.filter((e) => e.type === 'compaction' && e.phase === 'failed');
    expect(failures.length).toBe(3);
    expect(
      events.some((e) => e.type === 'status' && /auto-compaction disabled/.test(e.message)),
    ).toBe(true);
  });
});
