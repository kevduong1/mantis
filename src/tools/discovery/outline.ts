/**
 * Pure symbol extraction for the outline tool and the repo map. Line numbers
 * are 1-based to match read's "N:content" convention; `span` (lines until the
 * next symbol) tells the model exactly what `limit` to pass to read.
 */
import { specForExt } from './lang.js';

export interface SymbolEntry {
  /** 1-based line number of the declaring line. */
  line: number;
  /** Trimmed declaration text. */
  text: string;
  /** Lines from this symbol to the next one (body-size hint for read). */
  span: number;
}

/** null = unsupported extension. */
export function extractOutline(content: string, ext: string): SymbolEntry[] | null {
  const spec = specForExt(ext);
  if (!spec) return null;

  const lines = content.split('\n');
  const entries: SymbolEntry[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] as string;
    if (line.trim() === '') continue;
    if (spec.patterns.some((p) => p.test(line))) {
      entries.push({ line: i + 1, text: line.trim(), span: 0 });
    }
  }
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i] as SymbolEntry;
    const next = entries[i + 1];
    entry.span = (next ? next.line : lines.length + 1) - entry.line;
  }
  return entries;
}
