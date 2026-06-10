/**
 * Zero-dep fuzzy path suggestions for "did you mean" error recovery: small
 * models misspell paths constantly, and copying a suggested exact path is the
 * one correction they perform reliably. Costs nothing until a path error
 * happens; the file walk is cached briefly.
 */
import path from 'node:path';
import { GlobberBackend } from './globber.js';

const CACHE_TTL_MS = 30_000;
const MAX_FILES = 20_000;
/** Below this, a suggestion is more likely to mislead than help. */
const SCORE_FLOOR = 0.65;

export function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (a.length === 0) return b.length;
  if (b.length === 0) return a.length;
  let prev: number[] = Array.from({ length: b.length + 1 }, (_, i) => i);
  let curr: number[] = new Array<number>(b.length + 1).fill(0);
  for (let i = 1; i <= a.length; i++) {
    curr[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min((curr[j - 1] as number) + 1, (prev[j] as number) + 1, (prev[j - 1] as number) + cost);
    }
    [prev, curr] = [curr, prev];
  }
  return prev[b.length] as number;
}

function similarity(a: string, b: string): number {
  const max = Math.max(a.length, b.length);
  if (max === 0) return 1;
  return 1 - levenshtein(a, b) / max;
}

/** True when every char of `query` appears in `text` in order. */
function isSubsequence(query: string, text: string): boolean {
  let qi = 0;
  for (let ti = 0; ti < text.length && qi < query.length; ti++) {
    if (text[ti] === query[qi]) qi++;
  }
  return qi === query.length;
}

const normalize = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]/g, '');

/**
 * Score 0..1: basename similarity dominates, with a bonus for shared directory
 * segments; a full-path subsequence match is the fallback for mangled names.
 */
export function scorePath(query: string, candidate: string): number {
  const q = query.toLowerCase();
  const c = candidate.toLowerCase();
  const qBase = path.basename(q);
  const cBase = path.basename(c);

  const qSegs = path.dirname(q).split('/').filter((s) => s !== '' && s !== '.');
  const cSegs = new Set(path.dirname(c).split('/').filter((s) => s !== '' && s !== '.'));
  const segOverlap = qSegs.length === 0 ? 1 : qSegs.filter((s) => cSegs.has(s)).length / qSegs.length;

  const score = 0.8 * similarity(qBase, cBase) + 0.2 * segOverlap;
  if (score >= SCORE_FLOOR) return score;

  const nq = normalize(q);
  if (nq.length >= 5 && isSubsequence(nq, normalize(c))) return SCORE_FLOOR + 0.01;
  return score;
}

export class FuzzyIndex {
  private paths: string[] = [];
  private fetchedAt = 0;
  private pending: Promise<string[]> | null = null;
  private globber = new GlobberBackend();

  constructor(private cwd: string) {}

  private filePaths(signal: AbortSignal): Promise<string[]> {
    if (Date.now() - this.fetchedAt < CACHE_TTL_MS) return Promise.resolve(this.paths);
    if (this.pending) return this.pending;
    this.pending = this.globber
      .glob({ pattern: '**/*', path: this.cwd, maxResults: MAX_FILES }, signal)
      .then(({ paths }) => {
        this.paths = paths;
        this.fetchedAt = Date.now();
        return paths;
      })
      .finally(() => {
        this.pending = null;
      });
    return this.pending;
  }

  /** Top-k closest project paths to `query`, best first; [] when nothing clears the floor. */
  async suggest(query: string, signal: AbortSignal, k = 3): Promise<string[]> {
    let paths: string[];
    try {
      paths = await this.filePaths(signal);
    } catch {
      return [];
    }
    const scored: { p: string; score: number }[] = [];
    for (const p of paths) {
      const score = scorePath(query, p);
      if (score >= SCORE_FLOOR) scored.push({ p, score });
    }
    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, k).map((s) => s.p);
  }
}
