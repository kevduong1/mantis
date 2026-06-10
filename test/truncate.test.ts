import { describe, expect, it } from 'vitest';
import { capLine, headTailTruncate, numberedLineWindow, tailTruncate, toolResultBudget } from '../src/tools/truncate.js';

describe('numberedLineWindow', () => {
  const lines = Array.from({ length: 100 }, (_, i) => `line ${i + 1}`);

  it('numbers lines grep-style', () => {
    const out = numberedLineWindow(lines.slice(0, 3), { maxTokens: 1000 });
    expect(out.text).toBe('1:line 1\n2:line 2\n3:line 3');
    expect(out.truncated).toBe(false);
  });

  it('respects offset and limit with a continuation hint', () => {
    const out = numberedLineWindow(lines, { offset: 10, limit: 5, maxTokens: 10_000 });
    expect(out.text).toContain('10:line 10');
    expect(out.text).toContain('14:line 14');
    expect(out.text).toContain('[lines 10-14 of 100 — call read with offset=15 for more]');
  });

  it('cuts at the token budget with the same affordance', () => {
    const out = numberedLineWindow(lines, { maxTokens: 30 });
    expect(out.truncated).toBe(true);
    expect(out.end).toBeLessThan(100);
    expect(out.text).toMatch(/offset=\d+ for more\]/);
  });

  it('handles offset past the end', () => {
    const out = numberedLineWindow(lines, { offset: 500, maxTokens: 100 });
    expect(out.text).toContain('past the end');
  });
});

describe('headTailTruncate', () => {
  it('passes small output through untouched', () => {
    const out = headTailTruncate('a\nb\nc', 1000);
    expect(out.truncated).toBe(false);
    expect(out.text).toBe('a\nb\nc');
  });

  it('keeps head and tail, marking what was omitted', () => {
    const raw = Array.from({ length: 500 }, (_, i) => `row ${i}`).join('\n');
    const out = headTailTruncate(raw, 100, 5);
    expect(out.truncated).toBe(true);
    expect(out.text).toContain('row 0');
    expect(out.text).toContain('row 499'); // errors live at the end
    expect(out.text).toMatch(/truncated: showing first 5 \+ last \d+ of 500 lines/);
  });
});

describe('capLine / tailTruncate / budget', () => {
  it('caps very long lines with a note', () => {
    const capped = capLine('x'.repeat(600));
    expect(capped.length).toBeLessThan(600);
    expect(capped).toContain('…(+100 chars)');
  });

  it('tail-truncates with a dropped-lines note', () => {
    const out = tailTruncate(Array.from({ length: 200 }, (_, i) => `l${i}`).join('\n'), 50);
    expect(out.truncated).toBe(true);
    expect(out.text).toMatch(/\[truncated — \d+ more lines\]/);
  });

  it('clamps the tool result budget to [1000, 25000]', () => {
    expect(toolResultBudget(2000)).toBe(1000);
    expect(toolResultBudget(40_000)).toBe(6000);
    expect(toolResultBudget(1_000_000)).toBe(25_000);
  });
});
