import type {
  PermissionDecision,
  PermissionMode,
  PermissionOption,
  PermissionRequest,
} from '../engine/events.js';
import type { ToolCall } from '../engine/messages.js';
import type { ToolDef } from '../tools/types.js';
import { Deferred, abortError } from '../util/async.js';
import { shortId } from '../util/ids.js';

export type AskHandler = (req: PermissionRequest) => Promise<PermissionDecision>;

export interface BrokerEvents {
  onRequest?(req: PermissionRequest): void;
  onResolved?(id: string, behavior: 'allow' | 'deny'): void;
}

/**
 * Decides whether a tool call may run. Order: session allows → mode policy → ask.
 * Asks either go to an injected handler (headless) or are emitted as events and
 * resolved via respond() (interactive UI).
 */
export class PermissionBroker {
  mode: PermissionMode;
  private sessionAllows = new Set<string>();
  private pending = new Map<string, Deferred<PermissionDecision>>();
  private askHandler?: AskHandler;
  private events: BrokerEvents;

  constructor(opts: { mode: PermissionMode; askHandler?: AskHandler; events?: BrokerEvents }) {
    this.mode = opts.mode;
    this.askHandler = opts.askHandler;
    this.events = opts.events ?? {};
  }

  setMode(mode: PermissionMode): void {
    this.mode = mode;
  }

  addSessionAllow(rule: string): void {
    this.sessionAllows.add(rule);
  }

  async check(
    call: ToolCall,
    def: ToolDef,
    signal: AbortSignal,
  ): Promise<{ allowed: boolean; feedback?: string }> {
    if (this.mode === 'yolo') return { allowed: true };
    if (def.readOnly) return { allowed: true };
    if (this.sessionAllows.has(def.name)) return { allowed: true };

    const decision = await this.ask(
      {
        id: shortId(8),
        kind: 'tool',
        toolName: call.name,
        summary: summarizeCall(call),
        detail: detailCall(call),
        options: defaultOptions(call.name),
      },
      signal,
    );

    if (decision.behavior === 'allow') {
      if (decision.remember) this.sessionAllows.add(def.name);
      return { allowed: true };
    }
    return { allowed: false, feedback: decision.feedback };
  }

  /** Raise an arbitrary request (plan approval uses this). */
  async ask(req: PermissionRequest, signal: AbortSignal): Promise<PermissionDecision> {
    if (this.askHandler) {
      const decision = await this.askHandler(req);
      this.events.onResolved?.(req.id, decision.behavior);
      return decision;
    }

    const deferred = new Deferred<PermissionDecision>();
    this.pending.set(req.id, deferred);
    this.events.onRequest?.(req);

    const onAbort = () => {
      this.pending.delete(req.id);
      deferred.reject(abortError());
    };
    signal.addEventListener('abort', onAbort, { once: true });
    try {
      const decision = await deferred.promise;
      this.events.onResolved?.(req.id, decision.behavior);
      return decision;
    } catch {
      this.events.onResolved?.(req.id, 'deny');
      return { behavior: 'deny', feedback: 'cancelled' };
    } finally {
      signal.removeEventListener('abort', onAbort);
    }
  }

  respond(id: string, decision: PermissionDecision): boolean {
    const deferred = this.pending.get(id);
    if (!deferred) return false;
    this.pending.delete(id);
    deferred.resolve(decision);
    return true;
  }

  get pendingIds(): string[] {
    return [...this.pending.keys()];
  }
}

function summarizeCall(call: ToolCall): string {
  switch (call.name) {
    case 'bash':
      return `bash: ${String(call.args.command ?? '').slice(0, 120)}`;
    case 'write':
      return `write ${String(call.args.path ?? '')}`;
    case 'edit':
      return `edit ${String(call.args.path ?? '')}`;
    default: {
      const argText = JSON.stringify(call.args);
      return `${call.name} ${argText.length > 80 ? `${argText.slice(0, 80)}…` : argText}`;
    }
  }
}

function detailCall(call: ToolCall): string | undefined {
  if (call.name === 'bash') return String(call.args.command ?? '');
  if (call.name === 'write') {
    const content = String(call.args.content ?? '');
    return content.length > 2000 ? `${content.slice(0, 2000)}\n…` : content;
  }
  if (call.name === 'edit') {
    return `- ${String(call.args.old_string ?? '')}\n+ ${String(call.args.new_string ?? '')}`.slice(0, 2000);
  }
  return undefined;
}

function defaultOptions(toolName: string): PermissionOption[] {
  return [
    { id: 'allow', label: 'Allow' },
    { id: 'allow-always', label: `Allow ${toolName} for this session`, rule: toolName },
    { id: 'deny', label: 'Deny' },
  ];
}
