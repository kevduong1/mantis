export interface CompletionItem {
  /** Text spliced into the editor when accepted. */
  value: string;
  label: string;
  detail?: string;
}

export interface CompletionProvider {
  /**
   * Inspect the text before the caret on the caret's logical line.
   * Return the match span start (code-unit index) + query, or null.
   */
  match(before: string, lineIndex: number): { start: number; query: string } | null;
  complete(query: string): CompletionItem[] | Promise<CompletionItem[]>;
}

/**
 * Subsequence fuzzy score: higher is better, -1 means no match.
 * Bonuses for consecutive runs and word/start anchors.
 */
export function fuzzyScore(query: string, candidate: string): number {
  if (query === '') return 0;
  const q = query.toLowerCase();
  const c = candidate.toLowerCase();
  let qi = 0;
  let score = 0;
  let streak = 0;
  for (let ci = 0; ci < c.length && qi < q.length; ci++) {
    if (c[ci] === q[qi]) {
      streak++;
      score += 1 + streak * 2 + (ci === 0 ? 8 : isWordStart(c, ci) ? 4 : 0);
      qi++;
    } else {
      streak = 0;
    }
  }
  if (qi < q.length) return -1;
  return score - (c.length - q.length) * 0.1; // mild brevity preference
}

function isWordStart(s: string, i: number): boolean {
  if (i === 0) return true;
  const prev = s[i - 1] as string;
  return prev === '-' || prev === '_' || prev === '/' || prev === '.' || prev === ' ';
}

export function fuzzyFilter(query: string, items: CompletionItem[], max = 8): CompletionItem[] {
  return items
    .map((item) => ({ item, score: fuzzyScore(query, item.label) }))
    .filter(({ score }) => score >= 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, max)
    .map(({ item }) => item);
}
