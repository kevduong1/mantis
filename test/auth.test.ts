import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { authPath, readAuth, setAuthKey } from '../src/config/auth.js';
import { loadConfig } from '../src/config/load.js';
import { ProviderRegistry } from '../src/providers/registry.js';

let tmp: string;
beforeEach(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'mantis-auth-'));
  process.env.MANTIS_HOME = path.join(tmp, '.mantis');
});
afterEach(async () => {
  delete process.env.MANTIS_HOME;
  await fs.rm(tmp, { recursive: true, force: true });
});

describe('auth store', () => {
  it('saves, overwrites, and clears keys', async () => {
    expect(await readAuth()).toEqual({});

    const first = await setAuthKey('openrouter', 'sk-or-aaaa');
    expect(first.replaced).toBe(false);
    expect(first.file).toBe(authPath());
    expect(await readAuth()).toEqual({ openrouter: 'sk-or-aaaa' });

    const second = await setAuthKey('openrouter', 'sk-or-bbbb');
    expect(second.replaced).toBe(true);
    expect(await readAuth()).toEqual({ openrouter: 'sk-or-bbbb' });

    await setAuthKey('openrouter', null);
    expect(await readAuth()).toEqual({});
  });

  it('writes the file with owner-only permissions', async () => {
    await setAuthKey('anthropic', 'sk-ant-xxxx');
    const mode = (await fs.stat(authPath())).mode & 0o777;
    expect(mode).toBe(0o600);
  });

  it('returns {} for invalid or non-object auth.json', async () => {
    await fs.mkdir(path.dirname(authPath()), { recursive: true });
    await fs.writeFile(authPath(), 'not json');
    expect(await readAuth()).toEqual({});
    await fs.writeFile(authPath(), '["x"]');
    expect(await readAuth()).toEqual({});
  });
});

describe('loadConfig auth merge', () => {
  it('saved keys win over config apiKey and env vars', async () => {
    process.env.FAKE_KEY_ENV = 'from-env';
    try {
      await setAuthKey('openrouter', 'from-auth');
      const { config } = await loadConfig({
        cwd: tmp,
        overrides: {
          providers: {
            openrouter: { type: 'openai-compat', baseUrl: 'http://x', apiKey: 'from-config', apiKeyEnv: 'FAKE_KEY_ENV' },
          },
        },
      });
      expect(config.providers.openrouter?.apiKey).toBe('from-auth');
    } finally {
      delete process.env.FAKE_KEY_ENV;
    }
  });

  it('ignores saved keys for unknown providers', async () => {
    await setAuthKey('nonexistent', 'sk-zzz');
    const { config } = await loadConfig({ cwd: tmp });
    expect(config.providers.nonexistent).toBeUndefined();
  });
});

describe('ProviderRegistry.invalidate', () => {
  it('drops the cached adapter so new credentials apply', async () => {
    const { config } = await loadConfig({ cwd: tmp });
    const registry = new ProviderRegistry(config);
    const before = registry.getAdapter('ollama');
    expect(registry.getAdapter('ollama')).toBe(before); // cached
    registry.invalidate('ollama');
    expect(registry.getAdapter('ollama')).not.toBe(before);
  });
});
