import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildSummaryMessage } from '../src/compaction/prompt.js';
import { createEngine } from '../src/engine/engine.js';
import type { AgentEvent } from '../src/engine/events.js';
import { scrubSpecialTokens } from '../src/engine/loop.js';
import { resolveProfile } from '../src/providers/profiles.js';
import { ScriptedProvider, textStep } from './fakes/scripted-provider.js';

describe('scrubSpecialTokens', () => {
  it('strips leaked chat-template tokens', () => {
    expect(scrubSpecialTokens('the answer is 42<|im_end|>')).toBe('the answer is 42');
    expect(scrubSpecialTokens('done<|eot_id|><|start_header_id|>')).toBe('done');
    expect(scrubSpecialTokens('done</s>')).toBe('done');
    expect(scrubSpecialTokens('a < b and c <| d')).toBe('a < b and c <| d');
  });
});

describe('per-family profile defaults', () => {
  it('tunes qwen coder for tool-call reliability', () => {
    const p = resolveProfile('qwen2.5-coder:14b');
    expect(p.temperature).toBe(0.2);
    expect(p.promptHints?.join(' ')).toContain('Do not narrate');
  });

  it('reins in deepseek-r1 reasoning', () => {
    const p = resolveProfile('deepseek-r1:14b');
    expect(p.temperature).toBe(0.6);
    expect(p.thinking).toBe('native');
    expect(p.promptHints?.join(' ')).toContain('Keep thinking brief');
  });

  it('warns gemma about its small window', () => {
    const p = resolveProfile('gemma2:9b');
    expect(p.contextWindow).toBe(8192);
    expect(p.promptHints?.join(' ')).toContain('small windows');
  });
});

describe('task re-pinning in compaction summaries', () => {
  it('pins the original request before the summary', () => {
    const text = buildSummaryMessage('S'.repeat(220), [], null, 'fix the login bug in auth.ts');
    expect(text.indexOf('Original request (verbatim):\nfix the login bug in auth.ts')).toBeGreaterThan(-1);
    expect(text.indexOf('Original request')).toBeLessThan(text.indexOf('Summary of everything so far'));
  });

  it('omits the section when there is no original request', () => {
    expect(buildSummaryMessage('summary', [])).not.toContain('Original request');
  });
});

describe('prompted-mode fallback hint', () => {
  let tmp: string;
  let workDir: string;

  beforeEach(async () => {
    tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'mantis-hint-'));
    process.env.MANTIS_HOME = path.join(tmp, '.mantis');
    workDir = path.join(tmp, 'work');
    await fs.mkdir(workDir, { recursive: true });
  });

  afterEach(async () => {
    delete process.env.MANTIS_HOME;
    await fs.rm(tmp, { recursive: true, force: true });
  });

  it('suggests toolMode:"prompted" when markup leaks into native-mode text', async () => {
    const provider = new ScriptedProvider([
      textStep('I will read it: <tool_call>{"name":"read","arguments":{"path":"a.txt"}}</tool_call>'),
    ]);
    const engine = await createEngine({
      cwd: workDir,
      model: 'ollama/test-model',
      adapterFactory: () => provider,
      permissionHandler: async () => ({ behavior: 'allow' }),
      configOverrides: { sessionTitles: false, orientation: { autoOrient: false } },
    });
    const events: AgentEvent[] = [];
    engine.on((ev) => events.push(ev));
    await engine.handleInput('read a.txt');
    await engine.dispose();

    const hint = events.find((e) => e.type === 'status' && e.message.includes('toolMode:"prompted"'));
    expect(hint).toBeTruthy();
  });
});
