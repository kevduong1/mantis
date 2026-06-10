/**
 * Edit-string matching with graduated recovery for small-model sloppiness:
 *   1. exact substring match
 *   2. line-trimmed match (whitespace-insensitive per line)
 *   3. uniform indent-shift (every line off by the same leading whitespace)
 * When nothing matches, produce closest-region suggestions so the model can
 * re-read and copy exactly.
 */

export interface Match {
  /** Character index in content. */
  index: number;
  /** Actual old text found in the file (may differ from oldStr under recovery). */
  actualOld: string;
  /** new_string adjusted to the file's actual indentation. */
  actualNew: string;
}

export interface MatchOutcome {
  strategy: 'exact' | 'trimmed' | 'indent-shift' | 'none';
  matches: Match[];
}

export function findMatches(content: string, oldStr: string, newStr: string): MatchOutcome {
  const exact = findExact(content, oldStr, newStr);
  if (exact.length > 0) return { strategy: 'exact', matches: exact };

  const shifted = findIndentShift(content, oldStr, newStr);
  if (shifted.length > 0) return { strategy: 'indent-shift', matches: shifted };

  const trimmed = findLineTrimmed(content, oldStr, newStr);
  if (trimmed.length > 0) return { strategy: 'trimmed', matches: trimmed };

  return { strategy: 'none', matches: [] };
}

function findExact(content: string, oldStr: string, newStr: string): Match[] {
  const matches: Match[] = [];
  let from = 0;
  while (true) {
    const idx = content.indexOf(oldStr, from);
    if (idx === -1) break;
    matches.push({ index: idx, actualOld: oldStr, actualNew: newStr });
    from = idx + Math.max(oldStr.length, 1);
  }
  return matches;
}

interface LineSpan {
  startLine: number;
  lineCount: number;
}

function lineSpansWhere(
  contentLines: string[],
  oldLines: string[],
  predicate: (fileLine: string, oldLine: string, lineOffset: number) => boolean,
): LineSpan[] {
  const spans: LineSpan[] = [];
  outer: for (let i = 0; i + oldLines.length <= contentLines.length; i++) {
    for (let j = 0; j < oldLines.length; j++) {
      if (!predicate(contentLines[i + j] as string, oldLines[j] as string, j)) continue outer;
    }
    spans.push({ startLine: i, lineCount: oldLines.length });
  }
  return spans;
}

function spanToMatch(
  content: string,
  contentLines: string[],
  span: LineSpan,
  actualNew: string,
): Match {
  let index = 0;
  for (let i = 0; i < span.startLine; i++) index += (contentLines[i] as string).length + 1;
  const actualOld = contentLines.slice(span.startLine, span.startLine + span.lineCount).join('\n');
  return { index, actualOld, actualNew };
}

/** Lines match when trimmed; replacement adopts the file's leading whitespace per line. */
function findLineTrimmed(content: string, oldStr: string, newStr: string): Match[] {
  const contentLines = content.split('\n');
  const oldLines = oldStr.split('\n');
  const spans = lineSpansWhere(contentLines, oldLines, (a, b) => a.trim() === b.trim());

  return spans.map((span) => {
    // Re-indent each new line using the indent delta observed on the first old line.
    const fileFirst = contentLines[span.startLine] as string;
    const oldFirst = oldLines[0] as string;
    const fileIndent = leadingWhitespace(fileFirst);
    const oldIndent = leadingWhitespace(oldFirst);
    const adjusted = shiftIndent(newStr, oldIndent, fileIndent);
    return spanToMatch(content, contentLines, span, adjusted);
  });
}

/** Every line differs by the same leading-whitespace prefix. */
function findIndentShift(content: string, oldStr: string, newStr: string): Match[] {
  const contentLines = content.split('\n');
  const oldLines = oldStr.split('\n');

  const spans = lineSpansWhere(contentLines, oldLines, (fileLine, oldLine, offset) => {
    if (offset === 0) return fileLine.trimEnd().endsWith(oldLine.trim()) && fileLine.trim() === oldLine.trim();
    return fileLine.trim() === oldLine.trim();
  }).filter((span) => {
    // Verify the indent delta is uniform across all lines.
    const first = contentLines[span.startLine] as string;
    const delta = indentDelta(first, oldLines[0] as string);
    if (delta === null) return false;
    for (let j = 1; j < span.lineCount; j++) {
      const fileLine = contentLines[span.startLine + j] as string;
      const oldLine = oldLines[j] as string;
      if (fileLine.trim() === '' && oldLine.trim() === '') continue;
      if (indentDelta(fileLine, oldLine) !== delta) return false;
    }
    return true;
  });

  return spans.map((span) => {
    const delta = indentDelta(contentLines[span.startLine] as string, oldLines[0] as string) ?? '';
    const adjusted = newStr
      .split('\n')
      .map((l) => (l.trim() === '' ? l : delta + l))
      .join('\n');
    return spanToMatch(content, contentLines, span, adjusted);
  });
}

/** Extra leading whitespace the file line has over the old line, or null if not a pure shift. */
function indentDelta(fileLine: string, oldLine: string): string | null {
  if (fileLine.trim() !== oldLine.trim()) return null;
  const fileIndent = leadingWhitespace(fileLine);
  const oldIndent = leadingWhitespace(oldLine);
  if (!fileIndent.startsWith(oldIndent)) return null;
  return fileIndent.slice(oldIndent.length);
}

function leadingWhitespace(s: string): string {
  return /^[ \t]*/.exec(s)?.[0] ?? '';
}

function shiftIndent(text: string, fromIndent: string, toIndent: string): string {
  return text
    .split('\n')
    .map((line) => {
      if (line.trim() === '') return line;
      if (line.startsWith(fromIndent)) return toIndent + line.slice(fromIndent.length);
      return line;
    })
    .join('\n');
}

/** Formats the 1–2 regions most similar to oldStr, for "0 matches" errors. */
export function suggestClosest(content: string, oldStr: string, maxSuggestions = 2): string[] {
  const contentLines = content.split('\n');
  const oldLines = oldStr.split('\n').map((l) => l.trim());
  const windowSize = Math.min(oldLines.length, 8);
  if (windowSize === 0 || contentLines.length === 0) return [];

  const scored: Array<{ start: number; score: number }> = [];
  for (let i = 0; i + windowSize <= contentLines.length; i++) {
    let hits = 0;
    for (let j = 0; j < windowSize; j++) {
      const fileLine = (contentLines[i + j] as string).trim();
      const oldLine = oldLines[j] as string;
      if (fileLine === oldLine) hits += 1;
      else if (oldLine.length > 4 && fileLine.includes(oldLine)) hits += 0.7;
      else if (fileLine.length > 4 && oldLine.includes(fileLine)) hits += 0.5;
      else hits += 0.8 * wordJaccard(fileLine, oldLine);
    }
    const score = hits / windowSize;
    if (score >= 0.45) scored.push({ start: i, score });
  }

  scored.sort((a, b) => b.score - a.score);
  const picked: Array<{ start: number; score: number }> = [];
  for (const candidate of scored) {
    if (picked.some((p) => Math.abs(p.start - candidate.start) < windowSize)) continue;
    picked.push(candidate);
    if (picked.length >= maxSuggestions) break;
  }

  return picked.map(({ start }) => {
    const slice = contentLines
      .slice(start, start + Math.min(windowSize, 4))
      .map((l, i) => `${start + i + 1}:${l}`)
      .join('\n');
    return slice;
  });
}

/** Word-set overlap (Jaccard) — catches near-misses like a dropped space. */
function wordJaccard(a: string, b: string): number {
  const wordsA = new Set(a.split(/[^a-zA-Z0-9_]+/).filter((w) => w.length > 0));
  const wordsB = new Set(b.split(/[^a-zA-Z0-9_]+/).filter((w) => w.length > 0));
  if (wordsA.size === 0 || wordsB.size === 0) return 0;
  let common = 0;
  for (const w of wordsA) if (wordsB.has(w)) common++;
  return common / (wordsA.size + wordsB.size - common);
}
