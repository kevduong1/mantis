import type { Message, Usage } from '../engine/messages.js';
import { estimateTokens } from '../util/tokens.js';

const PER_MESSAGE_OVERHEAD = 8;
/** Safety factor when no server-reported usage anchors the estimate. */
const UNANCHORED_MARGIN = 1.1;

/**
 * Context-size accounting. Authoritative anchor: the last API-reported
 * promptTokens (covers system + tools + the first `anchorCount` messages).
 * Everything appended since is estimated at chars/4.
 */
export class TokenLedger {
  private anchor: { tokens: number; messageCount: number } | null = null;

  /** Record usage from a completed step. `messageCount` = messages in that request. */
  record(usage: Usage, messageCount: number): void {
    if (usage.promptTokens === undefined) return;
    this.anchor = { tokens: usage.promptTokens, messageCount };
  }

  /** Compaction/pruning rewrote history — the anchor no longer applies. */
  reset(): void {
    this.anchor = null;
  }

  /** Estimated prompt tokens if a request were sent now. */
  estimate(messages: Message[], systemTokens: number, toolSchemaTokens: number): number {
    if (this.anchor && this.anchor.messageCount <= messages.length) {
      let total = this.anchor.tokens;
      for (let i = this.anchor.messageCount; i < messages.length; i++) {
        total += messageTokens(messages[i] as Message);
      }
      return total;
    }
    let total = systemTokens + toolSchemaTokens;
    for (const m of messages) total += messageTokens(m);
    return Math.round(total * UNANCHORED_MARGIN);
  }

  get hasAnchor(): boolean {
    return this.anchor !== null;
  }
}

export function messageTokens(m: Message): number {
  let chars = m.content.length;
  if (m.role === 'assistant') {
    if (m.thinking) chars += m.thinking.length;
    for (const call of m.toolCalls ?? []) {
      chars += call.rawArgs.length + call.name.length + 16;
    }
  }
  return estimateTokens('x'.repeat(chars)) + PER_MESSAGE_OVERHEAD;
}
