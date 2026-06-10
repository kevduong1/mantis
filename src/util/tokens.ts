/**
 * Crude token estimation. Local servers use many different tokenizers, so we
 * anchor real accounting on API-reported usage and use chars/4 only for deltas
 * and pre-flight checks (see compaction/ledger).
 */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

/** Fixed per-message overhead (role markers, separators) added by chat templates. */
export const MESSAGE_OVERHEAD_TOKENS = 8;

export function estimateMessageTokens(content: string): number {
  return estimateTokens(content) + MESSAGE_OVERHEAD_TOKENS;
}
