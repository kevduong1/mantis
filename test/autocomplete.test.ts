import { describe, expect, it } from 'vitest';
import { fuzzyFilter, fuzzyScore } from '../src/tui/components/autocomplete.js';

describe('fuzzyScore', () => {
  it('matches subsequences, rejects non-matches', () => {
    expect(fuzzyScore('mdl', '/model')).toBeGreaterThan(0);
    expect(fuzzyScore('xyz', '/model')).toBe(-1);
  });
  it('prefers prefix and word-start matches', () => {
    const prefix = fuzzyScore('mo', '/model');
    const scattered = fuzzyScore('oe', '/model');
    expect(prefix).toBeGreaterThan(scattered);
  });
  it('empty query matches everything neutrally', () => {
    expect(fuzzyScore('', '/anything')).toBe(0);
  });
});

describe('fuzzyFilter', () => {
  const items = [
    { value: '/model ', label: '/model' },
    { value: '/mode ', label: '/mode' },
    { value: '/new ', label: '/new' },
    { value: '/help ', label: '/help' },
  ];
  it('ranks better matches first and caps results', () => {
    const out = fuzzyFilter('mod', items, 2);
    expect(out).toHaveLength(2);
    expect(out[0]?.label).toBe('/mode'); // shorter candidate wins on brevity
  });
  it('returns all on empty query', () => {
    expect(fuzzyFilter('', items)).toHaveLength(4);
  });
});
