import { stripVTControlCharacters } from 'node:util';

/**
 * Vendored terminal width measurement on Node builtins (Intl.Segmenter +
 * stripVTControlCharacters). Ambiguous-width edge cases are accepted as
 * imperfect — terminals disagree on those anyway.
 */

const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const pictographic = /\p{Extended_Pictographic}/u;
const combining = /^\p{M}+$/u;

/** East Asian Wide / Fullwidth ranges (compact table). */
const WIDE_RANGES: Array<[number, number]> = [
  [0x1100, 0x115f], // Hangul Jamo
  [0x2e80, 0x303e], // CJK Radicals .. CJK Symbols
  [0x3041, 0x33ff], // Hiragana .. CJK Compatibility
  [0x3400, 0x4dbf], // CJK Ext A
  [0x4e00, 0x9fff], // CJK Unified
  [0xa000, 0xa4cf], // Yi
  [0xa960, 0xa97f], // Hangul Jamo Ext-A
  [0xac00, 0xd7a3], // Hangul Syllables
  [0xf900, 0xfaff], // CJK Compatibility Ideographs
  [0xfe10, 0xfe19], // Vertical forms
  [0xfe30, 0xfe6f], // CJK Compatibility Forms
  [0xff00, 0xff60], // Fullwidth Forms
  [0xffe0, 0xffe6], // Fullwidth Signs
  [0x1b000, 0x1b001], // Kana supplement
  [0x1f200, 0x1f251], // Enclosed Ideographic
  [0x20000, 0x2fffd], // CJK Ext B+
  [0x30000, 0x3fffd],
];

function isWideCodepoint(cp: number): boolean {
  for (const [lo, hi] of WIDE_RANGES) {
    if (cp >= lo && cp <= hi) return true;
    if (cp < lo) break;
  }
  return false;
}

/** Display width of one grapheme cluster: 0, 1, or 2 columns. */
export function graphemeWidth(grapheme: string): number {
  const cp = grapheme.codePointAt(0);
  if (cp === undefined) return 0;
  if (cp < 0x20 || (cp >= 0x7f && cp < 0xa0)) return 0; // control
  if (combining.test(grapheme)) return 0;
  if (cp === 0x200b || cp === 0x200d || cp === 0xfeff) return 0; // zero-width
  if (isWideCodepoint(cp)) return 2;
  if (pictographic.test(grapheme)) return 2; // emoji presentation
  return 1;
}

/** Visible width of a string (ANSI stripped, grapheme-aware). */
export function stringWidth(s: string): number {
  if (s === '') return 0;
  const clean = stripVTControlCharacters(s);
  if (clean === '') return 0;
  let width = 0;
  for (const { segment } of segmenter.segment(clean)) {
    width += graphemeWidth(segment);
  }
  return width;
}

/** Iterate grapheme clusters of a plain (ANSI-free) string. */
export function graphemes(s: string): string[] {
  return [...segmenter.segment(s)].map((seg) => seg.segment);
}
