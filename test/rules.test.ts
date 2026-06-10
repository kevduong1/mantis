import { describe, expect, it } from 'vitest';
import { matchAny, parseRule, parseRules, ruleMatches, wildcardMatch } from '../src/permissions/rules.js';
import type { ToolCall } from '../src/engine/messages.js';

function call(name: string, args: Record<string, unknown>): ToolCall {
  return { id: 'c', name, args, rawArgs: JSON.stringify(args) };
}

describe('parseRule', () => {
  it('parses bare tool names', () => {
    expect(parseRule('bash')).toEqual({ tool: 'bash', pattern: undefined, raw: 'bash' });
  });
  it('parses patterns', () => {
    expect(parseRule('bash(npm test*)')).toEqual({ tool: 'bash', pattern: 'npm test*', raw: 'bash(npm test*)' });
    expect(parseRule('write(src/**)')).toEqual({ tool: 'write', pattern: 'src/**', raw: 'write(src/**)' });
  });
  it('rejects malformed rules', () => {
    expect(parseRule('???')).toBeNull();
    expect(parseRule('')).toBeNull();
  });
});

describe('ruleMatches', () => {
  it('bare tool matches any call to that tool', () => {
    const rule = parseRule('write');
    expect(ruleMatches(rule!, call('write', { path: 'x' }))).toBe(true);
    expect(ruleMatches(rule!, call('edit', { path: 'x' }))).toBe(false);
  });

  it('bash patterns match the command string', () => {
    const rule = parseRule('bash(npm test*)');
    expect(ruleMatches(rule!, call('bash', { command: 'npm test' }))).toBe(true);
    expect(ruleMatches(rule!, call('bash', { command: 'npm test -- --watch' }))).toBe(true);
    expect(ruleMatches(rule!, call('bash', { command: 'npm install' }))).toBe(false);
  });

  it('file patterns match paths with globs', () => {
    const rule = parseRule('write(src/**)');
    expect(ruleMatches(rule!, call('write', { path: 'src/a.ts' }))).toBe(true);
    expect(ruleMatches(rule!, call('write', { path: 'src/deep/b.ts' }))).toBe(true);
    expect(ruleMatches(rule!, call('write', { path: 'test/a.ts' }))).toBe(false);
  });

  it('matchAny returns the first matching rule', () => {
    const rules = parseRules(['bash(git *)', 'write']);
    expect(matchAny(rules, call('bash', { command: 'git status' }))?.raw).toBe('bash(git *)');
    expect(matchAny(rules, call('bash', { command: 'ls' }))).toBeNull();
  });
});

describe('wildcardMatch', () => {
  it('* spans within a path segment', () => {
    expect(wildcardMatch('src/*.ts', 'src/a.ts')).toBe(true);
    expect(wildcardMatch('src/*.ts', 'src/deep/a.ts')).toBe(false);
  });
  it('** spans across segments', () => {
    expect(wildcardMatch('src/**', 'src/deep/a.ts')).toBe(true);
    expect(wildcardMatch('**/*.test.ts', 'a/b/c.test.ts')).toBe(true);
  });
  it('* spans everything for non-path patterns', () => {
    expect(wildcardMatch('npm *', 'npm run build')).toBe(true);
  });
  it('escapes regex metacharacters', () => {
    expect(wildcardMatch('a.b', 'a.b')).toBe(true);
    expect(wildcardMatch('a.b', 'axb')).toBe(false);
  });
});
