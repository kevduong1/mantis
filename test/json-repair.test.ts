import { describe, expect, it } from 'vitest';
import { extractJsonObject, parseToolArgs, repairNote } from '../src/providers/json-repair.js';

describe('parseToolArgs', () => {
  const good: Array<[string, string, Record<string, unknown>]> = [
    ['strict json', '{"path":"a.ts"}', { path: 'a.ts' }],
    ['empty string', '', {}],
    ['whitespace', '  \n ', {}],
    ['literal null', 'null', {}],
    ['trailing comma', '{"path":"a.ts",}', { path: 'a.ts' }],
    ['single quotes', "{'path': 'a.ts'}", { path: 'a.ts' }],
    ['unquoted keys', '{path: "a.ts", limit: 5}', { path: 'a.ts', limit: 5 }],
    ['python literals', '{"flag": True, "x": None}', { flag: true, x: null }],
    ['fenced json', '```json\n{"path":"a.ts"}\n```', { path: 'a.ts' }],
    ['fence no lang', '```\n{"path":"a.ts"}\n```', { path: 'a.ts' }],
    ['prose prefix', 'Sure! Here are the args: {"path":"a.ts"}', { path: 'a.ts' }],
    ['prose suffix', '{"path":"a.ts"} hope that helps', { path: 'a.ts' }],
    ['unclosed brace', '{"path":"a.ts"', { path: 'a.ts' }],
    ['newline in string', '{"content":"line1\nline2"}', { content: 'line1\nline2' }],
    ['nested object', '{"a":{"b":[1,2]},"c":"x"}', { a: { b: [1, 2] }, c: 'x' }],
    ['braces inside strings', '{"cmd":"echo {hi}"}', { cmd: 'echo {hi}' }],
    ['escaped quotes', '{"cmd":"say \\"hi\\""}', { cmd: 'say "hi"' }],
    ['duplicate-ish sloppy', '{"path": "a.ts" "limit": 3}', { path: 'a.ts', limit: 3 }],
  ];

  for (const [name, input, expected] of good) {
    it(`accepts ${name}`, () => {
      const result = parseToolArgs(input);
      expect(result.ok, `should parse: ${input}`).toBe(true);
      if (result.ok) expect(result.value).toEqual(expected);
    });
  }

  it('reports the rung that succeeded', () => {
    const strict = parseToolArgs('{"a":1}');
    expect(strict.ok && strict.rung).toBe('strict');
    const extracted = parseToolArgs('Sure! {"a":1}');
    expect(extracted.ok && extracted.rung).toBe('extracted');
    const repaired = parseToolArgs('{a: 1,}');
    expect(repaired.ok && repaired.rung).toBe('repaired');
  });

  it('derives a human note from the rung', () => {
    expect(repairNote('strict')).toBeNull();
    expect(repairNote('extracted')).toMatch(/extracted/);
    expect(repairNote('repaired')).toMatch(/repaired/);
  });

  const bad: Array<[string, string]> = [
    ['bare array', '[1,2,3]'],
    ['bare string', '"hello"'],
    ['no json at all', 'just some prose with no braces'],
  ];
  for (const [name, input] of bad) {
    it(`rejects ${name}`, () => {
      expect(parseToolArgs(input).ok).toBe(false);
    });
  }
});

describe('extractJsonObject', () => {
  it('extracts first balanced object', () => {
    expect(extractJsonObject('x {"a":{"b":1}} y {"c":2}')).toBe('{"a":{"b":1}}');
  });
  it('respects braces inside strings', () => {
    expect(extractJsonObject('{"s":"}{"}')).toBe('{"s":"}{"}');
  });
  it('returns open tail for unbalanced input', () => {
    expect(extractJsonObject('{"a":1')).toBe('{"a":1');
  });
  it('returns null when no object exists', () => {
    expect(extractJsonObject('nothing here')).toBeNull();
  });
});
