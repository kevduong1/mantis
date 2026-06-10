import { describe, expect, it } from 'vitest';
import { findMatches, suggestClosest } from '../src/tools/edit-matcher.js';
import { stripLineNumberPrefixes } from '../src/tools/edit.js';

const FILE = [
  'function greet(name) {',
  '  console.log("hi " + name);',
  '}',
  '',
  'function farewell(name) {',
  '  console.log("bye " + name);',
  '}',
].join('\n');

describe('findMatches', () => {
  it('finds an exact unique match', () => {
    const out = findMatches(FILE, 'console.log("hi " + name);', 'log.info(`hi ${name}`);');
    expect(out.strategy).toBe('exact');
    expect(out.matches).toHaveLength(1);
  });

  it('finds multiple exact matches', () => {
    const out = findMatches(FILE, 'console.log', 'log.info');
    expect(out.strategy).toBe('exact');
    expect(out.matches).toHaveLength(2);
  });

  it('matches unindented old_string mid-line via exact substring semantics', () => {
    // Model dropped the leading indent — substring matching starts after it,
    // so the file's indentation survives the replacement untouched.
    const out = findMatches(FILE, 'console.log("hi " + name);\n}', 'print(name);\n}');
    expect(out.strategy).toBe('exact');
    expect(out.matches).toHaveLength(1);
  });

  it('recovers when the model used the wrong indentation (trimmed)', () => {
    // Model wrote 4-space indent; the file uses 2.
    const out = findMatches(
      FILE,
      '    console.log("hi " + name);\n}',
      '    print(name);\n}',
    );
    expect(out.strategy).toBe('trimmed');
    expect(out.matches).toHaveLength(1);
    expect(out.matches[0]?.actualOld).toBe('  console.log("hi " + name);\n}');
    // replacement re-indented from the model's 4 spaces to the file's 2
    expect(out.matches[0]?.actualNew).toBe('  print(name);\n}');
  });

  it('reports none for absent text', () => {
    const out = findMatches(FILE, 'no such line', 'x');
    expect(out.strategy).toBe('none');
  });
});

describe('suggestClosest', () => {
  it('suggests the nearest region with line numbers', () => {
    const suggestions = suggestClosest(FILE, 'console.log("hi" + name);'); // missing space
    expect(suggestions.length).toBeGreaterThan(0);
    expect(suggestions[0]).toMatch(/2:\s*console\.log/);
  });
  it('returns nothing for totally unrelated text', () => {
    expect(suggestClosest(FILE, 'zzz qqq\nwww eee\nrrr ttt')).toHaveLength(0);
  });
});

describe('stripLineNumberPrefixes', () => {
  it('strips grep-style prefixes when most lines have them', () => {
    expect(stripLineNumberPrefixes('12:const a = 1;\n13:const b = 2;')).toBe(
      'const a = 1;\nconst b = 2;',
    );
  });
  it('leaves untouched text without prefixes', () => {
    const s = 'const a = 1;\nconst b = 2;';
    expect(stripLineNumberPrefixes(s)).toBe(s);
  });
});
