import { estimateTokens } from '../util/tokens.js';

export const MAX_LINE_CHARS = 500;

/** Caps a single line, noting how much was dropped. */
export function capLine(line: string, maxChars = MAX_LINE_CHARS): string {
  if (line.length <= maxChars) return line;
  return `${line.slice(0, maxChars)}…(+${line.length - maxChars} chars)`;
}

/**
 * Derives the per-tool-result token budget from the context economics:
 * 15% of usable context, clamped to [1000, 25000].
 */
export function toolResultBudget(usableContextTokens: number): number {
  return Math.max(1000, Math.min(25_000, Math.round(usableContextTokens * 0.15)));
}

/** Repo-orientation map budget: ~2% of usable context (tree-only at 8k). */
export function repoMapBudget(usableContextTokens: number): number {
  return Math.max(150, Math.min(1500, Math.round(usableContextTokens * 0.02)));
}

/** /explore context-pack budget: ~5% of usable context. */
export function contextPackBudget(usableContextTokens: number): number {
  return Math.max(400, Math.min(1800, Math.round(usableContextTokens * 0.05)));
}

export interface LineWindowResult {
  text: string;
  truncated: boolean;
  /** 1-based inclusive range of returned lines. */
  start: number;
  end: number;
  totalLines: number;
}

/**
 * Returns a numbered window of lines (grep-style "N:content"), bounded by both
 * a line limit and a token budget. The continuation trailer tells the model
 * exactly how to get more.
 */
export function numberedLineWindow(
  lines: string[],
  opts: { offset?: number; limit?: number; maxTokens: number },
): LineWindowResult {
  const totalLines = lines.length;
  const start = Math.max(1, opts.offset ?? 1);
  if (start > totalLines) {
    return { text: `[offset ${start} is past the end — file has ${totalLines} lines]`, truncated: false, start, end: start, totalLines };
  }
  const requestedEnd = opts.limit ? Math.min(totalLines, start + opts.limit - 1) : totalLines;

  const out: string[] = [];
  let tokens = 0;
  let end = start - 1;
  for (let n = start; n <= requestedEnd; n++) {
    const line = `${n}:${capLine(lines[n - 1] as string)}`;
    const cost = estimateTokens(line) + 1;
    if (tokens + cost > opts.maxTokens && out.length > 0) break;
    out.push(line);
    tokens += cost;
    end = n;
  }

  const truncated = end < totalLines;
  let text = out.join('\n');
  if (truncated) {
    text += `\n[lines ${start}-${end} of ${totalLines} — call read with offset=${end + 1} for more]`;
  }
  return { text, truncated, start, end, totalLines };
}

export interface HeadTailResult {
  text: string;
  truncated: boolean;
  totalLines: number;
}

/**
 * Keeps the first `headLines` lines and as much of the tail as fits the token
 * budget — errors usually live at the end of command output.
 */
export function headTailTruncate(raw: string, maxTokens: number, headLines = 10): HeadTailResult {
  const text = raw.replace(/\r\n/g, '\n');
  if (estimateTokens(text) <= maxTokens) {
    return { text, truncated: false, totalLines: countLines(text) };
  }

  const lines = text.split('\n');
  const totalLines = lines.length;
  const head = lines.slice(0, headLines).map((l) => capLine(l));
  const headText = head.join('\n');
  const headTokens = estimateTokens(headText);
  const tailBudget = Math.max(200, maxTokens - headTokens - 50);

  const tail: string[] = [];
  let tailTokens = 0;
  for (let i = lines.length - 1; i >= headLines; i--) {
    const line = capLine(lines[i] as string);
    const cost = estimateTokens(line) + 1;
    if (tailTokens + cost > tailBudget) break;
    tail.unshift(line);
    tailTokens += cost;
  }

  const omitted = totalLines - head.length - tail.length;
  const marker = `[... truncated: showing first ${head.length} + last ${tail.length} of ${totalLines} lines (${omitted} omitted) ...]`;
  return { text: [headText, marker, tail.join('\n')].join('\n'), truncated: true, totalLines };
}

/** Simple tail truncation by token budget, with a note about what was cut. */
export function tailTruncate(text: string, maxTokens: number): { text: string; truncated: boolean } {
  if (estimateTokens(text) <= maxTokens) return { text, truncated: false };
  const keepChars = maxTokens * 4;
  const cut = text.slice(0, keepChars);
  const lastNewline = cut.lastIndexOf('\n');
  const kept = lastNewline > keepChars / 2 ? cut.slice(0, lastNewline) : cut;
  const droppedLines = countLines(text.slice(kept.length));
  return { text: `${kept}\n[truncated — ${droppedLines} more lines]`, truncated: true };
}

function countLines(s: string): number {
  if (s === '') return 0;
  return s.split('\n').length;
}
