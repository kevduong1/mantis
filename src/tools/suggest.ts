import type { ToolContext } from './types.js';

/** "Did you mean" suffix for path-not-found errors; '' when no good match. */
export async function pathSuggestion(ctx: ToolContext, query: string, signal: AbortSignal): Promise<string> {
  try {
    const matches = (await ctx.discovery?.fuzzy?.(query, signal)) ?? [];
    if (matches.length === 0) return '';
    return ` Did you mean: ${matches.slice(0, 2).join(' or ')}? (copy the exact path)`;
  } catch {
    return '';
  }
}
