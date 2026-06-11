import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { BUILTIN_COMMANDS } from '../src/commands/builtins.js';
import { loadCustomCommands, parseFrontmatter, substituteArgs } from '../src/commands/custom.js';
import { parseCommand } from '../src/commands/parse.js';
import { CommandRegistry } from '../src/commands/registry.js';
import type { CommandApi } from '../src/commands/types.js';
import { defaultConfig } from '../src/config/schema.js';

let tmp: string;
beforeEach(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'mantis-cmd-'));
  process.env.MANTIS_HOME = path.join(tmp, '.mantis');
});
afterEach(async () => {
  delete process.env.MANTIS_HOME;
  await fs.rm(tmp, { recursive: true, force: true });
});

function fakeApi(overrides: Partial<CommandApi> = {}): CommandApi {
  return {
    cwd: tmp,
    config: defaultConfig(),
    engineState: () => ({ sessionId: 's1', model: 'ollama/x', mode: 'ask', todos: [] }),
    setMode: async () => {},
    setModel: async () => {},
    newSession: async () => ({ sessionId: 's2' }),
    listSessions: async () => [],
    setConfigValue: async () => '/tmp/config.json',
    commands: () => [{ name: 'help', description: 'x' }],
    ...overrides,
  };
}

describe('parseCommand', () => {
  it('parses name and args', () => {
    expect(parseCommand('/model ollama/qwen')).toEqual({ name: 'model', args: 'ollama/qwen' });
    expect(parseCommand('/help')).toEqual({ name: 'help', args: '' });
    expect(parseCommand('/compact focus on the API\nplease')).toEqual({
      name: 'compact',
      args: 'focus on the API\nplease',
    });
  });
  it('rejects non-commands', () => {
    expect(parseCommand('hello /world')).toBeNull();
    expect(parseCommand('/')).toBeNull();
  });
});

describe('CommandRegistry', () => {
  it('executes builtins and resolves aliases', async () => {
    const reg = new CommandRegistry();
    for (const c of BUILTIN_COMMANDS) reg.register(c);

    const help = await reg.execute('/help', fakeApi());
    expect(help?.kind).toBe('message');

    let modeSet = '';
    const result = await reg.execute('/mode auto', fakeApi({ setMode: async (m) => void (modeSet = m) }));
    expect(result?.kind).toBe('message');
    expect(modeSet).toBe('auto');
  });

  it('suggests near-miss commands', async () => {
    const reg = new CommandRegistry();
    for (const c of BUILTIN_COMMANDS) reg.register(c);
    const result = await reg.execute('/hepl', fakeApi());
    expect(result?.kind === 'message' && result.text).toContain('did you mean /help');
  });

  it('switches models via /model', async () => {
    const reg = new CommandRegistry();
    for (const c of BUILTIN_COMMANDS) reg.register(c);
    let switched = '';
    const api = fakeApi({
      setModel: async (ref) => void (switched = ref),
      engineState: () => ({ sessionId: 's', model: switched || 'ollama/x', mode: 'ask', todos: [] }),
    });
    await reg.execute('/model ollama/qwen2.5-coder:7b', api);
    expect(switched).toBe('ollama/qwen2.5-coder:7b');
  });

  it('lists providers and key status via /models', async () => {
    const reg = new CommandRegistry();
    for (const c of BUILTIN_COMMANDS) reg.register(c);
    const result = await reg.execute('/models', fakeApi());
    expect(result?.kind).toBe('message');
    const text = result?.kind === 'message' ? result.text : '';
    expect(text).toContain('ollama');
    expect(text).toContain('anthropic');
    expect(text).toContain('/models <provider> <api-key>');
  });

  it('saves and clears api keys via /models', async () => {
    const reg = new CommandRegistry();
    for (const c of BUILTIN_COMMANDS) reg.register(c);
    const calls: Array<[string, string | null]> = [];
    const api = fakeApi({
      setApiKey: async (provider, key) => {
        calls.push([provider, key]);
        return { file: '/tmp/auth.json', replaced: key !== null };
      },
    });

    const saved = await reg.execute('/models anthropic sk-ant-secret-1234', api);
    expect(calls).toEqual([['anthropic', 'sk-ant-secret-1234']]);
    const savedText = saved?.kind === 'message' ? saved.text : '';
    expect(savedText).toContain('…1234');
    expect(savedText).toContain('overwrote');
    expect(savedText).not.toContain('sk-ant-secret-1234');

    const cleared = await reg.execute('/models anthropic clear', api);
    expect(calls[1]).toEqual(['anthropic', null]);
    expect(cleared?.kind === 'message' && cleared.text).toContain('removed');

    const usage = await reg.execute('/models anthropic', api);
    expect(usage?.kind === 'message' && usage.level).toBe('warn');
  });

  it('redacts api keys in /config output', async () => {
    const reg = new CommandRegistry();
    for (const c of BUILTIN_COMMANDS) reg.register(c);
    const config = defaultConfig();
    config.providers.secret = { type: 'openai-compat', baseUrl: 'http://x', apiKey: 'sk-very-secret' };
    const result = await reg.execute('/config', fakeApi({ config }));
    expect(result?.kind === 'message' && result.text).not.toContain('sk-very-secret');
    expect(result?.kind === 'message' && result.text).toContain('***');
  });
});

describe('custom commands', () => {
  it('parses frontmatter and substitutes arguments', () => {
    const { frontmatter, body } = parseFrontmatter('---\ndescription: review code\n---\nReview $1 with focus on $ARGUMENTS');
    expect(frontmatter.description).toBe('review code');
    expect(substituteArgs(body, 'src/a.ts security')).toBe('Review src/a.ts with focus on src/a.ts security');
  });

  it('loads .md commands from project and global dirs (project wins)', async () => {
    const globalDir = path.join(tmp, '.mantis', 'commands');
    const projectDir = path.join(tmp, '.mantis-project', '.mantis', 'commands');
    await fs.mkdir(globalDir, { recursive: true });
    await fs.mkdir(projectDir, { recursive: true });
    await fs.writeFile(path.join(globalDir, 'review.md'), '---\ndescription: global review\n---\nglobal body');
    await fs.writeFile(path.join(projectDir, 'review.md'), '---\ndescription: project review\n---\nproject body $ARGUMENTS');
    await fs.writeFile(path.join(globalDir, 'fix.md'), 'Fix the following: $ARGUMENTS');

    const commands = await loadCustomCommands(path.join(tmp, '.mantis-project'));
    const review = commands.find((c) => c.name === 'review');
    expect(review?.description).toBe('project review');
    const result = await review?.run(fakeApi(), 'the diff');
    expect(result).toEqual({ kind: 'prompt', text: 'project body the diff' });

    const fix = commands.find((c) => c.name === 'fix');
    expect(fix).toBeDefined(); // frontmatter-less file works too
  });
});
