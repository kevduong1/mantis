import { jsonrepair } from 'jsonrepair';

/**
 * Tool-argument parse ladder for sloppy small-model output:
 *   1. strict JSON.parse
 *   2. strip markdown fences / extract first balanced {...}
 *   3. jsonrepair (trailing commas, single quotes, unquoted keys, Python literals)
 *   4. fail with a reason the model can act on
 */
export type RepairRung = 'strict' | 'extracted' | 'repaired';

export type ArgsParseResult =
  | { ok: true; value: Record<string, unknown>; rung: RepairRung }
  | { ok: false; reason: string };

/** Human-readable note for non-strict rungs (null when no repair happened). */
export function repairNote(rung: RepairRung): string | null {
  if (rung === 'extracted') return 'extracted JSON from surrounding text';
  if (rung === 'repaired') return 'repaired malformed JSON';
  return null;
}

export function parseToolArgs(raw: string): ArgsParseResult {
  const trimmed = raw.trim();
  if (trimmed === '' || trimmed === 'null') return { ok: true, value: {}, rung: 'strict' };

  const strict = tryParse(trimmed);
  if (strict.ok) return strict;

  const extracted = extractJsonObject(trimmed);
  if (extracted !== null && extracted !== trimmed) {
    const viaExtract = tryParse(extracted);
    if (viaExtract.ok) return { ...viaExtract, rung: 'extracted' };
  }

  for (const candidate of extracted !== null ? [extracted, trimmed] : [trimmed]) {
    try {
      const repaired = jsonrepair(candidate);
      const parsed = tryParse(repaired);
      if (parsed.ok) return { ...parsed, rung: 'repaired' };
    } catch {
      // fall through
    }
  }

  return { ok: false, reason: strict.ok ? 'unparseable' : strict.reason };
}

function tryParse(text: string): ArgsParseResult {
  try {
    const value: unknown = JSON.parse(text);
    if (value === null) return { ok: true, value: {}, rung: 'strict' };
    if (typeof value !== 'object' || Array.isArray(value)) {
      return { ok: false, reason: 'arguments must be a JSON object' };
    }
    return { ok: true, value: value as Record<string, unknown>, rung: 'strict' };
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : 'invalid JSON' };
  }
}

/**
 * Strips ``` fences and pulls out the first balanced top-level {...} block,
 * respecting strings and escapes. Returns null when no object is found.
 */
export function extractJsonObject(text: string): string | null {
  let s = text;
  const fence = /```(?:json)?\s*([\s\S]*?)\s*```/.exec(s);
  if (fence?.[1]) s = fence[1];

  const start = s.indexOf('{');
  if (start === -1) return null;

  let depth = 0;
  let inString = false;
  let escape = false;
  for (let i = start; i < s.length; i++) {
    const ch = s[i];
    if (escape) {
      escape = false;
      continue;
    }
    if (ch === '\\') {
      if (inString) escape = true;
      continue;
    }
    if (ch === '"') {
      inString = !inString;
      continue;
    }
    if (inString) continue;
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return s.slice(start, i + 1);
    }
  }
  // Unbalanced — return from first brace so jsonrepair can try to close it.
  return s.slice(start);
}
