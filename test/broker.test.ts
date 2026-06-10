import { describe, expect, it } from 'vitest';
import { PermissionBroker } from '../src/permissions/broker.js';
import type { PermissionRequest } from '../src/engine/events.js';
import type { ToolCall } from '../src/engine/messages.js';
import type { ToolDef } from '../src/tools/types.js';
import { z } from 'zod';

const signal = new AbortController().signal;

function def(name: string, readOnly: boolean): ToolDef {
  return { name, description: '', schema: z.object({}), readOnly, run: async () => ({ content: '' }) };
}

function call(name: string, args: Record<string, unknown>): ToolCall {
  return { id: 'c', name, args, rawArgs: '' };
}

function broker(mode: 'plan' | 'ask' | 'auto' | 'yolo', opts: { allow?: string[]; deny?: string[]; onAsk?: (req: PermissionRequest) => 'allow' | 'deny' } = {}) {
  const asked: PermissionRequest[] = [];
  const b = new PermissionBroker({
    mode,
    cwd: '/project',
    allow: opts.allow,
    deny: opts.deny,
    askHandler: async (req) => {
      asked.push(req);
      return { behavior: opts.onAsk?.(req) ?? 'deny' };
    },
  });
  return { b, asked };
}

describe('PermissionBroker mode policy', () => {
  it('yolo allows everything, even deny-rule-free dangerous bash', async () => {
    const { b, asked } = broker('yolo');
    const res = await b.check(call('bash', { command: 'rm -rf /tmp/x' }), def('bash', false), signal);
    expect(res.allowed).toBe(true);
    expect(asked).toHaveLength(0);
  });

  it('deny rules beat yolo', async () => {
    const { b } = broker('yolo', { deny: ['bash(git push*)'] });
    const res = await b.check(call('bash', { command: 'git push origin main' }), def('bash', false), signal);
    expect(res.allowed).toBe(false);
    expect(res.feedback).toContain('deny rule');
  });

  it('ask mode: read-only tools and safe bash run silently, mutations ask', async () => {
    const { b, asked } = broker('ask');
    expect((await b.check(call('read', { path: 'x' }), def('read', true), signal)).allowed).toBe(true);
    expect((await b.check(call('bash', { command: 'git status' }), def('bash', false), signal)).allowed).toBe(true);
    expect(asked).toHaveLength(0);

    const res = await b.check(call('write', { path: 'x' }), def('write', false), signal);
    expect(res.allowed).toBe(false); // handler denies
    expect(asked).toHaveLength(1);
  });

  it('auto mode: in-project writes auto-allowed, escapes ask', async () => {
    const { b, asked } = broker('auto');
    expect((await b.check(call('write', { path: '/project/src/a.ts' }), def('write', false), signal)).allowed).toBe(true);
    expect(asked).toHaveLength(0);
    await b.check(call('write', { path: '/etc/passwd' }), def('write', false), signal);
    expect(asked).toHaveLength(1);
  });

  it('auto mode: unsafe bash asks, safe bash does not', async () => {
    const { b, asked } = broker('auto', { onAsk: () => 'allow' });
    expect((await b.check(call('bash', { command: 'ls && wc -l a' }), def('bash', false), signal)).allowed).toBe(true);
    expect(asked).toHaveLength(0);
    expect((await b.check(call('bash', { command: 'npm install' }), def('bash', false), signal)).allowed).toBe(true);
    expect(asked).toHaveLength(1);
  });

  it('plan mode: hard-denies mutations without asking', async () => {
    const { b, asked } = broker('plan');
    const res = await b.check(call('write', { path: 'x' }), def('write', false), signal);
    expect(res.allowed).toBe(false);
    expect(res.feedback).toContain('plan mode');
    const bashRes = await b.check(call('bash', { command: 'npm install' }), def('bash', false), signal);
    expect(bashRes.allowed).toBe(false);
    expect(asked).toHaveLength(0);
    expect((await b.check(call('bash', { command: 'git log' }), def('bash', false), signal)).allowed).toBe(true);
  });

  it('allow rules skip the ask', async () => {
    const { b, asked } = broker('ask', { allow: ['bash(npm test*)'] });
    expect((await b.check(call('bash', { command: 'npm test -- --run' }), def('bash', false), signal)).allowed).toBe(true);
    expect(asked).toHaveLength(0);
  });

  it('"always allow" remembers a session rule (bash prefix)', async () => {
    const askedOnce: PermissionRequest[] = [];
    const b = new PermissionBroker({
      mode: 'ask',
      cwd: '/project',
      askHandler: async (req) => {
        askedOnce.push(req);
        return { behavior: 'allow', remember: true };
      },
    });
    await b.check(call('bash', { command: 'npm install' }), def('bash', false), signal);
    expect(askedOnce).toHaveLength(1);
    // same command family no longer asks
    await b.check(call('bash', { command: 'npm run build' }), def('bash', false), signal);
    expect(askedOnce).toHaveLength(1);
    expect(b.sessionAllowRules).toContain('bash(npm*)');
  });
});
