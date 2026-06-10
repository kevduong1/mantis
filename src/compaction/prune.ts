import type { Message } from '../engine/messages.js';
import { messageTokens } from './ledger.js';

const PRUNE_HEAD_LINES = 5;
/** Don't bother pruning results smaller than this (chars). */
const MIN_PRUNE_CHARS = 400;

export interface PruneResult {
  prunedCount: number;
  tokensSaved: number;
}

/**
 * Tier (a) compaction: free, in-memory truncation of old tool results.
 * Never rewrites the JSONL — resume re-runs this deterministically.
 *
 * Protected: the last `keepLast` messages, compaction summaries, and the most
 * recent read result of any file that was later written/edited (the model may
 * still need that evidence to anchor further edits).
 */
export function pruneToolResults(messages: Message[], opts: { keepLast: number }): PruneResult {
  const protectedIdx = new Set<number>();

  // last K messages
  for (let i = Math.max(0, messages.length - opts.keepLast); i < messages.length; i++) {
    protectedIdx.add(i);
  }

  // map toolCallId → {name, path} from assistant messages
  const callInfo = new Map<string, { name: string; path?: string }>();
  for (const m of messages) {
    if (m.role !== 'assistant') continue;
    for (const call of m.toolCalls ?? []) {
      callInfo.set(call.id, {
        name: call.name,
        path: typeof call.args.path === 'string' ? call.args.path : undefined,
      });
    }
  }

  // evidence preservation: latest read of each path later written/edited
  const lastReadIdxByPath = new Map<string, number>();
  const editedPaths = new Set<string>();
  messages.forEach((m, idx) => {
    if (m.role === 'toolResult' && !m.isError) {
      const info = callInfo.get(m.toolCallId);
      if (info?.name === 'read' && info.path) lastReadIdxByPath.set(info.path, idx);
    }
    if (m.role === 'assistant') {
      for (const call of m.toolCalls ?? []) {
        if ((call.name === 'edit' || call.name === 'write') && typeof call.args.path === 'string') {
          editedPaths.add(call.args.path);
        }
      }
    }
  });
  for (const path of editedPaths) {
    const idx = lastReadIdxByPath.get(path);
    if (idx !== undefined) protectedIdx.add(idx);
  }

  let prunedCount = 0;
  let tokensSaved = 0;
  messages.forEach((m, idx) => {
    if (m.role !== 'toolResult') return;
    if (protectedIdx.has(idx)) return;
    if (m.meta?.pruned) return;
    if (m.content.length < MIN_PRUNE_CHARS) return;

    const before = messageTokens(m);
    const lines = m.content.split('\n');
    const head = lines.slice(0, PRUNE_HEAD_LINES).join('\n');
    const replacement =
      `${head}\n[pruned ${lines.length - PRUNE_HEAD_LINES} lines to save context — re-run ${m.toolName} if needed]`;

    messages[idx] = {
      ...m,
      content: replacement,
      meta: { ...m.meta, pruned: true },
    };
    prunedCount++;
    tokensSaved += before - messageTokens(messages[idx] as Message);
  });

  return { prunedCount, tokensSaved };
}
