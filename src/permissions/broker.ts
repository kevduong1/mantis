import path from 'node:path';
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
import { classifyBash } from './bash-classifier.js';
import { matchAny, parseRules, type PermissionRule } from './rules.js';

export type AskHandler = (req: PermissionRequest) => Promise<PermissionDecision>;

export interface BrokerEvents {
  onRequest?(req: PermissionRequest): void;
  onResolved?(id: string, behavior: 'allow' | 'deny'): void;
}

export interface CheckResult {
  allowed: boolean;
  feedback?: string;
}

/**
 * Tool-call gatekeeper. Evaluation order:
 *   deny rules → yolo → allow rules (config + session) → mode policy → ask.
 * Asks go to an injected handler (headless) or out as events (interactive).
 */
export class PermissionBroker {
  mode: PermissionMode;
  private denyRules: PermissionRule[];
  private allowRules: PermissionRule[];
  private sessionAllows: PermissionRule[] = [];
  private pending = new Map<string, Deferred<PermissionDecision>>();
  private askHandler?: AskHandler;
  private events: BrokerEvents;
  private cwd: string;

  constructor(opts: {
    mode: PermissionMode;
    cwd: string;
    allow?: string[];
    deny?: string[];
    askHandler?: AskHandler;
    events?: BrokerEvents;
  }) {
    this.mode = opts.mode;
    this.cwd = opts.cwd;
    this.allowRules = parseRules(opts.allow ?? []);
    this.denyRules = parseRules(opts.deny ?? []);
    this.askHandler = opts.askHandler;
    this.events = opts.events ?? {};
  }

  setMode(mode: PermissionMode): void {
    this.mode = mode;
  }

  addSessionAllow(rule: PermissionRule): void {
    this.sessionAllows.push(rule);
  }

  get sessionAllowRules(): string[] {
    return this.sessionAllows.map((r) => r.raw);
  }

  async check(call: ToolCall, def: ToolDef, signal: AbortSignal): Promise<CheckResult> {
    const denied = matchAny(this.denyRules, call);
    if (denied) {
      return { allowed: false, feedback: `blocked by deny rule "${denied.raw}"` };
    }
    if (this.mode === 'yolo') return { allowed: true };

    if (matchAny([...this.allowRules, ...this.sessionAllows], call)) {
      return { allowed: true };
    }

    const policy = this.modePolicy(call, def);
    if (policy === 'allow') return { allowed: true };
    if (typeof policy === 'object') return policy; // hard deny with feedback

    const decision = await this.ask(this.buildRequest(call), signal);
    if (decision.behavior === 'allow') {
      if (decision.remember) {
        this.addSessionAllow(rememberRule(call));
      }
      return { allowed: true };
    }
    return { allowed: false, feedback: decision.feedback };
  }

  private modePolicy(call: ToolCall, def: ToolDef): 'allow' | 'ask' | CheckResult {
    if (def.readOnly && call.name !== 'bash') {
      // read-only tools are always fine — except bash which needs classification
      if (this.mode !== 'plan') return 'allow';
    }

    switch (this.mode) {
      case 'plan': {
        if (call.name === 'bash') {
          return classifyBash(String(call.args.command ?? '')) === 'safe'
            ? 'allow'
            : {
                allowed: false,
                feedback: 'blocked in plan mode: only read-only commands are allowed while planning',
              };
        }
        if (def.readOnly) return 'allow';
        return {
          allowed: false,
          feedback: 'blocked in plan mode: finish the plan and call exit_plan_mode first',
        };
      }
      case 'auto': {
        if (call.name === 'bash') {
          return classifyBash(String(call.args.command ?? '')) === 'safe' ? 'allow' : 'ask';
        }
        if (call.name === 'write' || call.name === 'edit') {
          const target = path.resolve(this.cwd, String(call.args.path ?? ''));
          return target.startsWith(this.cwd + path.sep) || target === this.cwd ? 'allow' : 'ask';
        }
        return 'ask';
      }
      case 'ask':
      default: {
        if (call.name === 'bash' && classifyBash(String(call.args.command ?? '')) === 'safe') {
          return 'allow';
        }
        return 'ask';
      }
    }
  }

  private buildRequest(call: ToolCall): PermissionRequest {
    const dangerous = call.name === 'bash' && classifyBash(String(call.args.command ?? '')) === 'dangerous';
    return {
      id: shortId(8),
      kind: 'tool',
      toolName: call.name,
      summary: `${dangerous ? '⚠ ' : ''}${summarizeCall(call)}`,
      detail: detailCall(call),
      options: buildOptions(call),
    };
  }

  /** Raise an arbitrary request (plan approval reuses this). */
  async ask(req: PermissionRequest, signal: AbortSignal): Promise<PermissionDecision> {
    if (this.askHandler) {
      const decision = await this.askHandler(req);
      this.events.onResolved?.(req.id, decision.behavior);
      return decision;
    }

    const deferred = new Deferred<PermissionDecision>();
    this.pending.set(req.id, deferred);
    this.events.onRequest?.(req);

    const onAbort = (): void => {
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
}

/** Session-scoped rule remembered from "allow always". */
function rememberRule(call: ToolCall): PermissionRule {
  if (call.name === 'bash') {
    const first = String(call.args.command ?? '')
      .trim()
      .split(/\s+/)[0];
    if (first) {
      return { tool: 'bash', pattern: `${first}*`, raw: `bash(${first}*)` };
    }
  }
  return { tool: call.name, raw: call.name };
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

function buildOptions(call: ToolCall): PermissionOption[] {
  const remember = rememberRule(call);
  return [
    { id: 'allow', label: 'Allow' },
    { id: 'allow-always', label: `Always allow ${remember.raw} this session`, rule: remember.raw },
    { id: 'deny', label: 'Deny' },
  ];
}
