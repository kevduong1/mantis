import type { AgentState } from '../engine/agent.js';
import type { EventBus } from '../engine/events.js';
import type { Usage } from '../engine/messages.js';
import type { ResolvedModel } from '../providers/registry.js';
import { estimateTokens } from '../util/tokens.js';
import { log } from '../util/log.js';
import { TokenLedger } from './ledger.js';
import { pruneToolResults } from './prune.js';
import { summarizeAndCompact } from './summarize.js';

const MAX_AUTO_FAILURES = 3;

export interface CompactionDeps {
  events: EventBus;
  getState(): AgentState;
  /** Session model. */
  getResolved(): ResolvedModel;
  /** Model for summarization (compaction.model override or the session model). */
  getSummarizer(): ResolvedModel;
  getSystemPrompt(): string;
  thresholds(): { warnRatio: number; pruneRatio: number; triggerRatio: number; keepLastMessages: number };
  /** Cached repo orientation map, folded into the summary message (never regenerated here). */
  getOrientation?(): string | null;
  /** Estimated tool-schema request overhead (default 900). */
  getToolSchemaTokens?(): number;
}

/**
 * Per-session compaction state machine. Tiers:
 *   warn (one-time nudge to the model) → prune (free) → summarize (LLM).
 * A circuit breaker stops auto-summarization after repeated failures.
 */
export class CompactionController {
  readonly ledger = new TokenLedger();
  private warnedModel = false;
  private autoFailures = 0;
  autoDisabled = false;

  constructor(private deps: CompactionDeps) {}

  /** Called by the loop after each step's usage arrives. */
  recordUsage(usage: Usage, messageCountInRequest: number): void {
    this.ledger.record(usage, messageCountInRequest);
    this.emitGauge();
  }

  usage(): { usedTokens: number; budgetTokens: number; ratio: number } {
    const resolved = this.deps.getResolved();
    const state = this.deps.getState();
    const systemTokens = estimateTokens(this.deps.getSystemPrompt());
    const used = this.ledger.estimate(state.messages, systemTokens, this.deps.getToolSchemaTokens?.() ?? 900);
    const budget = resolved.profile.contextWindow - resolved.profile.maxOutputTokens;
    return { usedTokens: used, budgetTokens: budget, ratio: budget > 0 ? used / budget : 0 };
  }

  private emitGauge(): void {
    const { usedTokens, budgetTokens, ratio } = this.usage();
    this.deps.events.emit({ type: 'context', usedTokens, budgetTokens, ratio });
  }

  /** Called by the loop before each model request. */
  async beforeStep(signal: AbortSignal): Promise<void> {
    const t = this.deps.thresholds();
    let { ratio } = this.usage();

    // Cheapest remedies first: prune, then summarize, then (only if still
    // needed) nudge the model. Warning before compacting would persist a
    // stale reminder into the kept tail.
    if (ratio >= t.pruneRatio) {
      const decisionRatio = ratio;
      const state = this.deps.getState();
      const result = pruneToolResults(state.messages, { keepLast: t.keepLastMessages });
      if (result.prunedCount > 0) {
        this.ledger.reset();
        this.deps.events.emit({
          type: 'compaction',
          phase: 'end',
          kind: 'prune',
          tokensBefore: this.usage().usedTokens + result.tokensSaved,
          tokensAfter: this.usage().usedTokens,
          ratio: decisionRatio,
          threshold: t.pruneRatio,
        });
        ratio = this.usage().ratio;
        this.emitGauge();
        log('info', 'pruned tool results', {
          prunedCount: result.prunedCount,
          tokensSaved: result.tokensSaved,
          ratioBefore: decisionRatio,
          ratioAfter: ratio,
        });
      }
    }

    if (ratio >= t.triggerRatio && !this.autoDisabled) {
      await this.compact(signal, 'auto');
      ratio = this.usage().ratio;
    }

    if (ratio >= t.warnRatio && !this.warnedModel) {
      this.warnedModel = true;
      const state = this.deps.getState();
      await state.appendMessage({
        role: 'user',
        content: `[context is ${Math.round(ratio * 100)}% full — be concise, avoid re-reading files, and finish the current task]`,
        meta: { synthetic: true },
      });
    }
  }

  /** Tier (b)/(c). Manual /compact passes kind:'manual' (+ instructions). */
  async compact(signal: AbortSignal, kind: 'auto' | 'manual', instructions?: string): Promise<{ ok: boolean; error?: string }> {
    const before = this.usage();
    this.deps.events.emit({
      type: 'compaction',
      phase: 'start',
      kind,
      tokensBefore: before.usedTokens,
      ratio: before.ratio,
      ...(kind === 'auto' ? { threshold: this.deps.thresholds().triggerRatio } : {}),
    });

    const result = await summarizeAndCompact({
      state: this.deps.getState(),
      events: this.deps.events,
      resolved: this.deps.getSummarizer(),
      systemPrompt: this.deps.getSystemPrompt(),
      keepLastMessages: this.deps.thresholds().keepLastMessages,
      signal,
      kind,
      instructions,
      tokensBefore: before.usedTokens,
      orientation: this.deps.getOrientation?.() ?? null,
    });

    if (result.ok) {
      this.ledger.reset();
      this.warnedModel = false;
      const after = this.usage();
      this.deps.events.emit({
        type: 'compaction',
        phase: 'end',
        kind,
        tokensBefore: before.usedTokens,
        tokensAfter: after.usedTokens,
      });
      this.emitGauge();
      log('info', 'compaction succeeded', { kind, before: before.usedTokens, after: after.usedTokens });
      if (kind === 'auto') {
        // Shrink guard: a summary that leaves us at/over the trigger would
        // re-fire every step, summarizing the summary. Count it toward the
        // breaker instead of resetting it.
        if (after.ratio >= this.deps.thresholds().triggerRatio) {
          log('warn', 'compaction freed too little', { ratioAfter: after.ratio });
          this.deps.events.emit({
            type: 'status',
            level: 'warn',
            message: 'compaction freed too little context — the kept tail may be too large',
          });
          this.recordAutoFailure();
        } else {
          this.autoFailures = 0;
        }
      }
      return { ok: true };
    }

    this.deps.events.emit({ type: 'compaction', phase: 'failed', kind, error: result.error });
    log('warn', 'compaction failed', { kind, error: result.error });
    if (kind === 'auto') this.recordAutoFailure();
    return { ok: false, error: result.error };
  }

  private recordAutoFailure(): void {
    this.autoFailures++;
    if (this.autoFailures >= MAX_AUTO_FAILURES && !this.autoDisabled) {
      this.autoDisabled = true;
      this.deps.events.emit({
        type: 'status',
        level: 'warn',
        message:
          'auto-compaction disabled after 3 failures — try /compact <focus> manually, or /new for a fresh session',
      });
    }
  }
}
