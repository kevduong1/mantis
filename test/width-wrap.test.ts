import { describe, expect, it } from 'vitest';
import { stringWidth } from '../src/tui/text/width.js';
import { padEndAnsi, truncateAnsi, wrapAnsi } from '../src/tui/text/wrap.js';

describe('stringWidth', () => {
  it('measures ascii', () => {
    expect(stringWidth('hello')).toBe(5);
    expect(stringWidth('')).toBe(0);
  });
  it('measures CJK as double width', () => {
    expect(stringWidth('你好')).toBe(4);
    expect(stringWidth('カタカナ')).toBe(8);
    expect(stringWidth('한글')).toBe(4);
  });
  it('measures emoji as double width (incl. ZWJ families)', () => {
    expect(stringWidth('🎉')).toBe(2);
    expect(stringWidth('👨‍👩‍👧')).toBe(2);
  });
  it('treats combining marks as zero width', () => {
    expect(stringWidth('é')).toBe(1); // é decomposed
  });
  it('ignores ANSI escapes', () => {
    expect(stringWidth('\x1b[31mred\x1b[0m')).toBe(3);
  });
});

describe('wrapAnsi', () => {
  it('word-wraps at the width', () => {
    expect(wrapAnsi('the quick brown fox jumps', 10)).toEqual(['the quick', 'brown fox', 'jumps']);
  });
  it('hard-breaks over-long words', () => {
    expect(wrapAnsi('abcdefghij', 4)).toEqual(['abcd', 'efgh', 'ij']);
  });
  it('preserves existing newlines', () => {
    expect(wrapAnsi('a\n\nb', 10)).toEqual(['a', '', 'b']);
  });
  it('makes every styled line self-contained', () => {
    const red = '\x1b[31m';
    const reset = '\x1b[0m';
    const lines = wrapAnsi(`${red}one two three four${reset}`, 8);
    expect(lines.length).toBeGreaterThan(1);
    for (const line of lines) {
      expect(line.startsWith(red), `line should reopen style: ${JSON.stringify(line)}`).toBe(true);
      expect(line.endsWith(reset), `line should close style: ${JSON.stringify(line)}`).toBe(true);
    }
  });
  it('wraps CJK by display width', () => {
    const lines = wrapAnsi('你好世界你好', 4);
    expect(lines).toEqual(['你好', '世界', '你好']);
  });
});

describe('truncateAnsi / padEndAnsi', () => {
  it('truncates with ellipsis at display width', () => {
    expect(truncateAnsi('hello world', 8)).toBe('hello w…');
    expect(truncateAnsi('short', 8)).toBe('short');
  });
  it('does not split a wide char in half', () => {
    const out = truncateAnsi('你好世界', 5);
    expect(stringWidth(out)).toBeLessThanOrEqual(5);
  });
  it('pads to exact width', () => {
    expect(padEndAnsi('ab', 5)).toBe('ab   ');
    expect(stringWidth(padEndAnsi('\x1b[31mab\x1b[0m', 5))).toBe(5);
  });
});
