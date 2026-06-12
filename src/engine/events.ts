import type { AssistantMessage, StopReason, TodoItem, ToolCall, ToolResultMessage, Usage } from './messages.js';

/** Permission flow ------------------------------------------------------- */

export type PermissionMode = 'plan' | 'ask' | 'auto' | 'yolo';

export interface PermissionOption {
  id: 'allow' | 'allow-always' | 'deny';
  label: string;
  /** Rule persisted/remembered when 'allow-always' is chosen (e.g. "bash(npm test*)"). */
  rule?: string;
}

export interface PermissionRequest {
  id: string;
  kind: 'tool' | 'plan';
  toolName?: string;
  /** One-line human-readable summary ("bash: npm install", "write src/x.ts"). */
  summary: string;
  /** Full detail (command text, plan markdown) for expanded display. */
  detail?: string;
  options: PermissionOption[];
}

export interface PermissionDecision {
  behavior: 'allow' | 'deny';
  /** Remember as a session-scoped allow rule (from 'allow-always'). */
  remember?: boolean;
  /** Optional feedback forwarded to the model on deny (plan rejection notes). */
  feedback?: string;
}

/** Structured slash-command results ------------------------------------- */

export interface SessionSummary {
  id: string;
  path: string;
  createdAt: string;
  modifiedAt: string;
  title?: string;
  model?: string;
  preview?: string;
}

export type CommandResult =
  | { kind: 'message'; text: string; level?: 'info' | 'warn' | 'error' }
  | { kind: 'prompt'; text: string }
  | { kind: 'session-list'; sessions: SessionSummary[] }
  | { kind: 'data'; data: unknown }
  | { kind: 'noop' };

/** The event stream ------------------------------------------------------ */

export type AgentEvent =
  | { type: 'session'; sessionId: string; model: string; cwd: string; resumed: boolean }
  | { type: 'turn-start'; turnId: string }
  | { type: 'step-start'; turnId: string; step: number; model: string }
  | { type: 'text-delta'; text: string }
  | { type: 'thinking-delta'; text: string }
  | { type: 'assistant'; message: AssistantMessage }
  | { type: 'user-echo'; text: string; synthetic?: boolean }
  | { type: 'tool-start'; call: ToolCall }
  | { type: 'tool-output'; callId: string; chunk: string }
  | { type: 'tool-end'; callId: string; result: ToolResultMessage; durationMs: number }
  | { type: 'permission-request'; request: PermissionRequest }
  | { type: 'permission-resolved'; id: string; behavior: 'allow' | 'deny' }
  | { type: 'todos'; todos: TodoItem[] }
  | { type: 'plan'; phase: 'submitted' | 'approved' | 'rejected'; path?: string; feedback?: string }
  | {
      type: 'compaction';
      phase: 'start' | 'end' | 'failed';
      kind: 'auto' | 'manual' | 'prune';
      tokensBefore?: number;
      tokensAfter?: number;
      /** Decision rationale: context ratio that triggered this, and the threshold it crossed. */
      ratio?: number;
      threshold?: number;
      error?: string;
    }
  /** Machine-readable harness decision (repair ladder, loop detection, dedup) for bench counters. */
  | {
      type: 'harness';
      kind: 'repair' | 'loop-nudge' | 'loop-stop' | 'failed-call-nudge' | 'dedup';
      /** Tool name for tool-scoped kinds (repair, dedup, failed-call-nudge). */
      tool?: string;
      /** Detail such as the repair rung ('extracted' | 'repaired'). */
      detail?: string;
    }
  | { type: 'context'; usedTokens: number; budgetTokens: number; ratio: number }
  | { type: 'command-result'; result: CommandResult }
  | { type: 'mode'; mode: PermissionMode }
  | { type: 'model'; model: string }
  | { type: 'subagent'; agentId: string; parentCallId: string; event: AgentEvent }
  | { type: 'status'; level: 'info' | 'warn'; message: string }
  | { type: 'error'; code: string; message: string; retryable: boolean }
  | { type: 'turn-end'; turnId: string; stopReason: StopReason; usage: Usage };

/** Multi-listener event bus that also supports AsyncIterable consumption. */
export class EventBus {
  private listeners = new Set<(ev: AgentEvent) => void>();

  on(fn: (ev: AgentEvent) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  emit(ev: AgentEvent): void {
    for (const fn of this.listeners) {
      try {
        fn(ev);
      } catch {
        // listeners must not break the engine
      }
    }
  }

  /**
   * AsyncIterable view for headless consumers. Buffers without bound; each
   * call creates an independent iterator. Iteration ends when `close()` is
   * called on the returned handle (or the bus is disposed).
   */
  events(): AsyncIterableIterator<AgentEvent> & { close(): void } {
    const queue: AgentEvent[] = [];
    let notify: (() => void) | null = null;
    let closed = false;

    const off = this.on((ev) => {
      queue.push(ev);
      notify?.();
    });

    const iterator: AsyncIterableIterator<AgentEvent> & { close(): void } = {
      [Symbol.asyncIterator]() {
        return this;
      },
      async next(): Promise<IteratorResult<AgentEvent>> {
        while (queue.length === 0) {
          if (closed) return { done: true, value: undefined };
          await new Promise<void>((resolve) => {
            notify = resolve;
          });
          notify = null;
        }
        return { done: false, value: queue.shift() as AgentEvent };
      },
      async return(): Promise<IteratorResult<AgentEvent>> {
        iterator.close();
        return { done: true, value: undefined };
      },
      close(): void {
        closed = true;
        off();
        notify?.();
      },
    };
    return iterator;
  }
}
