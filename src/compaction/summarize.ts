import type { AgentState } from '../engine/agent.js';
import type { EventBus } from '../engine/events.js';
import type { Message, UserMessage } from '../engine/messages.js';
import type { ResolvedModel } from '../providers/registry.js';
import { streamWithRetry, describeError } from '../providers/retry.js';
import { estimateTokens } from '../util/tokens.js';
import { messageTokens } from './ledger.js';
import { buildCompactionPrompt, buildSummaryMessage, extractSummary } from './prompt.js';

const MIN_SUMMARY_CHARS = 200;
const SUMMARY_MAX_TOKENS = 2048;

export interface SummarizeOptions {
  state: AgentState;
  events: EventBus;
  /** Model used for summarization (may differ from the session model). */
  resolved: ResolvedModel;
  systemPrompt: string;
  keepLastMessages: number;
  signal: AbortSignal;
  kind: 'auto' | 'manual';
  instructions?: string;
  tokensBefore: number;
  /** Cached repo map folded into the summary message (post-compaction reorientation). */
  orientation?: string | null;
}

export interface SummarizeResult {
  ok: boolean;
  error?: string;
  summaryChars?: number;
}

/**
 * Tier (b)/(c) compaction: ask the model for a structured summary, then
 * rebuild the live context as [summary, ...last K messages verbatim].
 */
export async function summarizeAndCompact(opts: SummarizeOptions): Promise<SummarizeResult> {
  const { state } = opts;

  // Decide what survives verbatim BEFORE appending anything new.
  let keepStart = Math.max(0, state.messages.length - opts.keepLastMessages);
  // Never start the kept tail on a toolResult (its assistant call must come along).
  while (keepStart > 0 && (state.messages[keepStart] as Message).role === 'toolResult') {
    keepStart--;
  }
  const keptMessages = state.messages.slice(keepStart);
  const keptIds = state.msgIds.slice(keepStart);

  // ---- run the summarization request -----------------------------------------
  // The summarizer sees the full history; a smaller-context compaction.model
  // would 400 cryptically — fail fast with something actionable instead.
  const prompt = buildCompactionPrompt(opts.instructions);
  const maxTokens = Math.min(SUMMARY_MAX_TOKENS, opts.resolved.profile.maxOutputTokens);
  const inputEstimate =
    state.messages.reduce((acc, m) => acc + messageTokens(m), 0) + estimateTokens(prompt);
  if (inputEstimate > opts.resolved.profile.contextWindow - maxTokens) {
    return {
      ok: false,
      error:
        `summarizer "${opts.resolved.ref}" context window (${opts.resolved.profile.contextWindow}) is smaller than ` +
        `the conversation (~${inputEstimate} tokens) — set compaction.model to a larger-context model`,
    };
  }

  let raw = '';
  try {
    const request = {
      model: opts.resolved.modelId,
      system: 'You summarize coding sessions precisely.',
      messages: [...state.messages, { role: 'user', content: prompt } as UserMessage],
      maxTokens,
    };
    const stream = streamWithRetry(
      (signal) => opts.resolved.adapter.stream(request, signal),
      opts.signal,
      { maxAttempts: 2 },
    );
    for await (const ev of stream) {
      if (ev.type === 'text') raw += ev.delta;
    }
  } catch (err) {
    return { ok: false, error: describeError(err) };
  }

  const summary = extractSummary(raw);
  if (summary.length < MIN_SUMMARY_CHARS) {
    return { ok: false, error: `summary too short (${summary.length} chars)` };
  }

  // ---- rebuild the live context -----------------------------------------------
  const todoLines = state.todos.map(
    (t) => `- [${t.status === 'completed' ? 'x' : t.status === 'in_progress' ? '~' : ' '}] ${t.content}`,
  );
  const summaryMsg: UserMessage = {
    role: 'user',
    content: buildSummaryMessage(summary, todoLines, opts.orientation, originalRequest(state.messages)),
    meta: { compactSummary: true, synthetic: true },
  };

  const summaryId = await state.appendMessage(summaryMsg); // persists; pushes onto old context
  await state.store?.append({
    t: 'compact',
    ts: Date.now(),
    kind: opts.kind,
    summaryMsgId: summaryId,
    keep: keptIds,
    tokensBefore: opts.tokensBefore,
  });
  state.setLiveContext([summaryMsg, ...keptMessages], [summaryId, ...keptIds]);

  return { ok: true, summaryChars: summary.length };
}

const ORIGINAL_REQUEST_CHARS = 1200;

/**
 * The first real user message, pinned verbatim into every summary — small
 * summarizers routinely drop the original goal, and post-compaction drift is
 * the result.
 */
function originalRequest(messages: Message[]): string | null {
  for (const m of messages) {
    if (m.role !== 'user') continue;
    if (m.meta?.synthetic || m.meta?.compactSummary) continue;
    return m.content.length > ORIGINAL_REQUEST_CHARS ? `${m.content.slice(0, ORIGINAL_REQUEST_CHARS)}…` : m.content;
  }
  return null;
}
