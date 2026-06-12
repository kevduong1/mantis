import type { MantisConfig } from '../config/schema.js';
import type { PermissionBroker } from '../permissions/broker.js';
import { parseToolArgs, repairNote } from '../providers/json-repair.js';
import type { ResolvedModel } from '../providers/registry.js';
import { describeError, streamWithRetry } from '../providers/retry.js';
import type { ChatRequest } from '../providers/types.js';
import type { ToolRegistry } from '../tools/registry.js';
import type { ToolContext } from '../tools/types.js';
import { isAbortError } from '../util/async.js';
import { shortId } from '../util/ids.js';
import { log } from '../util/log.js';
import type { AgentState } from './agent.js';
import type { EventBus } from './events.js';
import { LoopDetector } from './loop-detect.js';
import {
  toolResultMessage,
  userMessage,
  type AssistantMessage,
  type StopReason,
  type ToolCall,
  type ToolResultMessage,
  type Usage,
} from './messages.js';
import type { SteeringQueue } from './queue.js';

export interface TurnRuntime {
  state: AgentState;
  events: EventBus;
  resolved: ResolvedModel;
  tools: ToolRegistry;
  broker: PermissionBroker;
  config: MantisConfig;
  systemPrompt: string;
  signal: AbortSignal;
  steering: SteeringQueue;
  toolContext: ToolContext;
  maxSteps?: number;
  /** Compaction hook: runs before each model request. */
  beforeStep?: (signal: AbortSignal) => Promise<void>;
  /** Token-ledger hook: usage from a completed step + request message count. */
  onStepUsage?: (usage: Usage, messageCountInRequest: number) => void;
  /** Post-edit verification hook (main agent only; subagents stay check-free). */
  runChecks?: (signal: AbortSignal) => Promise<Array<{ cmd: string; ok: boolean; output: string }>>;
}

export interface TurnResult {
  stopReason: StopReason;
  usage: Usage;
}

const MAX_CONSECUTIVE_ERRORS = 3;
const MAX_CONSECUTIVE_MALFORMED = 3;
const PARALLEL_READ_LIMIT = 4;
/** Check→fix cycles per turn before letting the model finish anyway. */
const MAX_CHECK_ROUNDS = 2;

/** Special tokens leaked by quantized models with broken chat templates. */
const LEAKED_TOKEN_RE = /<\|[a-z_]+\|>|<\/s>$/gi;

export function scrubSpecialTokens(text: string): string {
  return text.replace(LEAKED_TOKEN_RE, '');
}

/** Runs one turn: repeated model steps + tool execution until completion. */
export async function runTurn(rt: TurnRuntime): Promise<TurnResult> {
  const turnId = shortId();
  const maxSteps = rt.maxSteps ?? rt.config.maxStepsPerTurn;
  rt.events.emit({ type: 'turn-start', turnId });

  let finalStop: StopReason = 'stop';
  let finalUsage: Usage = {};
  let consecutiveErrorSteps = 0;
  let consecutiveMalformed = 0;
  let noToolsFinal = false;
  let turnDirty = false;
  let checkRounds = 0;
  const detector = new LoopDetector();

  for (let step = 1; step <= maxSteps + 1; step++) {
    if (rt.signal.aborted) {
      finalStop = 'aborted';
      break;
    }
    if (step > maxSteps && !noToolsFinal) break;

    try {
      await rt.beforeStep?.(rt.signal);
    } catch (err) {
      if (!rt.signal.aborted) {
        log('warn', 'beforeStep hook failed', { error: describeError(err) });
      }
    }
    rt.events.emit({ type: 'step-start', turnId, step, model: rt.resolved.ref });

    const profile = rt.resolved.profile;
    // Prompted mode needs tools on the request even when the server can't
    // parse native calls — the codec converts them to system-prompt docs.
    const toolsUsable = profile.supportsTools || profile.toolMode === 'prompted';
    const wireTools = toolsUsable && !noToolsFinal ? rt.tools.wireTools(profile, rt.state.mode) : undefined;
    const req: ChatRequest = {
      model: rt.resolved.modelId,
      system: rt.systemPrompt,
      // Snapshot: the state array keeps growing while a request is in flight.
      messages: [...rt.state.messages],
      tools: wireTools,
      maxTokens: profile.maxOutputTokens,
      ...(profile.temperature !== undefined ? { temperature: profile.temperature } : {}),
      ...(profile.stopSequences?.length ? { stopSequences: profile.stopSequences } : {}),
      ...(wireTools ? { parallelToolCalls: profile.supportsParallelToolCalls } : {}),
    };

    // ---- stream one model step --------------------------------------------
    let text = '';
    let thinking = '';
    let stepStop: StopReason = 'stop';
    let usage: Usage = {};
    const accs = new Map<number, { id?: string; name: string; args: string }>();

    try {
      const stream = streamWithRetry(
        (signal) => rt.resolved.adapter.stream(req, signal),
        rt.signal,
        {
          idleTimeoutMs: profile.limits?.idleTimeoutMs,
          onStatus: (message) => rt.events.emit({ type: 'status', level: 'warn', message }),
        },
      );
      for await (const ev of stream) {
        switch (ev.type) {
          case 'text':
            text += ev.delta;
            rt.events.emit({ type: 'text-delta', text: ev.delta });
            break;
          case 'thinking':
            thinking += ev.delta;
            rt.events.emit({ type: 'thinking-delta', text: ev.delta });
            break;
          case 'tool-call-start':
            accs.set(ev.index, { id: ev.id, name: ev.name, args: '' });
            break;
          case 'tool-call-delta': {
            const acc = accs.get(ev.index);
            if (acc) acc.args += ev.argsDelta;
            break;
          }
          case 'done':
            stepStop = ev.stopReason;
            usage = ev.usage;
            break;
          case 'error':
            throw new Error(ev.message);
        }
      }
    } catch (err) {
      if (rt.signal.aborted || isAbortError(err)) {
        finalStop = 'aborted';
        await finalizeAborted(rt, text, thinking, accs);
        break;
      }
      log('error', 'provider stream failed', { error: describeError(err) });
      rt.events.emit({ type: 'error', code: 'provider', message: describeError(err), retryable: false });
      finalStop = 'error';
      break;
    }

    if (usage.promptTokens !== undefined || usage.completionTokens !== undefined) {
      finalUsage = usage;
      rt.onStepUsage?.(usage, req.messages.length);
    }

    // ---- finalize assistant message ----------------------------------------
    const { toolCalls, malformedCount } = buildToolCalls(rt, turnId, accs);
    consecutiveMalformed = malformedCount > 0 ? consecutiveMalformed + 1 : 0;

    const assistant: AssistantMessage = {
      role: 'assistant',
      content: scrubSpecialTokens(text),
      ...(thinking ? { thinking } : {}),
      ...(toolCalls.length > 0 ? { toolCalls } : {}),
      stopReason: toolCalls.length > 0 ? 'tool_use' : stepStop,
      usage,
      model: rt.resolved.ref,
    };
    await rt.state.appendMessage(assistant);
    rt.events.emit({ type: 'assistant', message: assistant });

    if (toolCalls.length === 0) {
      // Markup in plain text = the model speaks prompted-style but the server
      // didn't parse it. Surface the config fix instead of failing silently.
      if (profile.toolMode === 'native' && wireTools && text.includes('<tool_call>')) {
        rt.events.emit({
          type: 'status',
          level: 'warn',
          message: `the model emitted <tool_call> markup the server did not parse — try toolMode:"prompted" in config.models["${rt.resolved.ref}"]`,
        });
      }
      // The model wants to finish. If it edited files and checks are
      // configured, verify first — failures go back as a synthetic message.
      if (turnDirty && rt.runChecks && checkRounds < MAX_CHECK_ROUNDS && stepStop === 'stop' && !noToolsFinal) {
        checkRounds++;
        let failed: Array<{ cmd: string; output: string }> = [];
        try {
          failed = (await rt.runChecks(rt.signal)).filter((r) => !r.ok);
        } catch (err) {
          log('warn', 'post-edit checks failed to run', { error: describeError(err) });
        }
        if (rt.signal.aborted) {
          finalStop = 'aborted';
          break;
        }
        if (failed.length > 0) {
          rt.events.emit({
            type: 'status',
            level: 'warn',
            message: `post-edit check failed: ${failed.map((f) => f.cmd).join(', ')}`,
          });
          const detail = failed.map((f) => `[post-edit check failed: ${f.cmd}]\n${f.output}`).join('\n\n');
          await rt.state.appendMessage(userMessage(`${detail}\nFix these before finishing.`, { synthetic: true }));
          continue;
        }
      }
      finalStop = stepStop;
      if (stepStop === 'length') {
        rt.events.emit({
          type: 'status',
          level: 'warn',
          message: 'response hit the output-token limit and may be cut off',
        });
      }
      break;
    }

    // ---- loop detection -------------------------------------------------------
    const loopVerdict = detector.checkStep(assistant);
    if (loopVerdict === 'stop') {
      rt.events.emit({ type: 'harness', kind: 'loop-stop' });
      rt.events.emit({
        type: 'status',
        level: 'warn',
        message: 'ending turn: the model kept repeating the same steps',
      });
      // answer the dangling calls so the wire stays valid, then stop
      for (const call of toolCalls) {
        await rt.state.appendMessage(toolResultMessage(call, '[loop detected — turn ended]', { isError: true }));
      }
      finalStop = 'error';
      break;
    }

    // ---- execute tools ------------------------------------------------------
    const results = await executeToolCalls(rt, toolCalls);
    let allErrored = results.length > 0;
    let failedCallNudge = false;
    for (let r = 0; r < results.length; r++) {
      const result = results[r] as ToolResultMessage;
      await rt.state.appendMessage(result);
      if (!result.isError) allErrored = false;
      if (!result.isError && rt.tools.get((toolCalls[r] as ToolCall).name)?.readOnly === false) turnDirty = true;
      if (detector.checkFailedCall(toolCalls[r] as ToolCall, result) === 'nudge') failedCallNudge = true;
    }

    if (loopVerdict === 'nudge') {
      rt.events.emit({ type: 'harness', kind: 'loop-nudge' });
      await rt.state.appendMessage(
        userMessage('[you repeated the same step — if the task is done, summarize and stop; otherwise change approach]', {
          synthetic: true,
        }),
      );
      rt.events.emit({ type: 'status', level: 'warn', message: 'nudged the model out of a repeat loop' });
    } else if (failedCallNudge) {
      rt.events.emit({ type: 'harness', kind: 'failed-call-nudge' });
      await rt.state.appendMessage(
        userMessage('[that exact tool call already failed — fix the arguments or try a different tool]', {
          synthetic: true,
        }),
      );
    }

    consecutiveErrorSteps = allErrored ? consecutiveErrorSteps + 1 : 0;
    if (consecutiveMalformed >= MAX_CONSECUTIVE_MALFORMED) {
      rt.events.emit({
        type: 'status',
        level: 'warn',
        message: 'ending turn: 3 consecutive steps with unparseable tool arguments',
      });
      if (profile.toolMode === 'native') {
        rt.events.emit({
          type: 'status',
          level: 'warn',
          message: `this model struggles with native tool calls — try toolMode:"prompted" in config.models["${rt.resolved.ref}"]`,
        });
      }
      finalStop = 'error';
      break;
    }
    if (consecutiveErrorSteps >= MAX_CONSECUTIVE_ERRORS) {
      rt.events.emit({
        type: 'status',
        level: 'warn',
        message: 'ending turn: 3 consecutive steps where every tool call failed',
      });
      finalStop = 'error';
      break;
    }

    // ---- steering: user input that arrived mid-turn -------------------------
    for (const queued of rt.steering.drain()) {
      await rt.state.appendMessage(userMessage(queued));
    }

    // ---- step-limit handling -------------------------------------------------
    if (step === maxSteps && !noToolsFinal) {
      noToolsFinal = true;
      await rt.state.appendMessage(
        userMessage('Step limit reached. Summarize the current state of the task and stop.', {
          synthetic: true,
        }),
      );
      rt.events.emit({ type: 'status', level: 'warn', message: `step limit (${maxSteps}) reached` });
    }
  }

  rt.events.emit({ type: 'turn-end', turnId, stopReason: finalStop, usage: finalUsage });
  return { stopReason: finalStop, usage: finalUsage };
}

/** Parses accumulated tool-call fragments into ToolCalls via the repair ladder. */
function buildToolCalls(
  rt: TurnRuntime,
  turnId: string,
  accs: Map<number, { id?: string; name: string; args: string }>,
): { toolCalls: ToolCall[]; malformedCount: number } {
  const toolCalls: ToolCall[] = [];
  let malformedCount = 0;
  const ordered = [...accs.entries()].sort((a, b) => a[0] - b[0]);

  for (const [index, acc] of ordered) {
    const id = acc.id || `call_${turnId}_${index}`;
    const parsed = parseToolArgs(acc.args);
    if (parsed.ok) {
      const note = repairNote(parsed.rung);
      if (note) {
        rt.events.emit({ type: 'harness', kind: 'repair', tool: acc.name, detail: parsed.rung });
        rt.events.emit({
          type: 'status',
          level: 'info',
          message: `${acc.name}: ${note}`,
        });
      }
      toolCalls.push({ id, name: acc.name, args: parsed.value, rawArgs: acc.args });
    } else {
      malformedCount++;
      toolCalls.push({ id, name: acc.name, args: {}, rawArgs: acc.args, parseError: parsed.reason });
    }
  }
  return { toolCalls, malformedCount };
}

/** On cancel: persist partial output and answer dangling calls so the wire stays valid. */
async function finalizeAborted(
  rt: TurnRuntime,
  text: string,
  thinking: string,
  accs: Map<number, { id?: string; name: string; args: string }>,
): Promise<void> {
  if (text === '' && thinking === '' && accs.size === 0) return;
  const { toolCalls } = buildToolCalls(rt, 'aborted', accs);
  const assistant: AssistantMessage = {
    role: 'assistant',
    content: text,
    ...(thinking ? { thinking } : {}),
    ...(toolCalls.length > 0 ? { toolCalls } : {}),
    stopReason: 'aborted',
    model: rt.resolved.ref,
  };
  await rt.state.appendMessage(assistant);
  rt.events.emit({ type: 'assistant', message: assistant });
  for (const call of toolCalls) {
    await rt.state.appendMessage(toolResultMessage(call, '[interrupted by user]', { isError: true }));
  }
}

/** Executes a step's tool calls; results return in call order. */
async function executeToolCalls(rt: TurnRuntime, calls: ToolCall[]): Promise<ToolResultMessage[]> {
  const profile = rt.resolved.profile;

  // Models configured for one-call-per-step sometimes emit several anyway:
  // run the first, teach the model about the rest.
  let effective = calls;
  let ignored: ToolCall[] = [];
  const duplicates: ToolCall[] = [];
  if (!profile.supportsParallelToolCalls && calls.length > 1) {
    effective = calls.slice(0, 1);
    ignored = calls.slice(1);
  } else if (calls.length > 1) {
    // Sloppy models emit the same call twice in one step (tagged + fenced,
    // or plain repetition): run it once, answer the copies.
    const seen = new Set<string>();
    const unique: ToolCall[] = [];
    for (const call of calls) {
      const key = `${call.name}\n${call.rawArgs}`;
      if (seen.has(key)) {
        duplicates.push(call);
        rt.events.emit({ type: 'harness', kind: 'dedup', tool: call.name });
      } else {
        seen.add(key);
        unique.push(call);
      }
    }
    effective = unique;
  }

  const results = new Map<string, ToolResultMessage>();

  const runOne = async (call: ToolCall): Promise<void> => {
    results.set(call.id, await executeSingleCall(rt, call));
  };

  // Group consecutive read-only calls for limited parallelism.
  let i = 0;
  while (i < effective.length) {
    if (rt.signal.aborted) {
      for (const call of effective.slice(i)) {
        results.set(call.id, toolResultMessage(call, '[interrupted by user]', { isError: true }));
      }
      break;
    }
    const call = effective[i] as ToolCall;
    const def = rt.tools.get(call.name);
    const isParallelizable = def?.readOnly === true;
    if (isParallelizable) {
      const group: ToolCall[] = [];
      while (i < effective.length) {
        const c = effective[i] as ToolCall;
        if (rt.tools.get(c.name)?.readOnly !== true) break;
        group.push(c);
        i++;
      }
      for (let g = 0; g < group.length; g += PARALLEL_READ_LIMIT) {
        await Promise.all(group.slice(g, g + PARALLEL_READ_LIMIT).map(runOne));
      }
    } else {
      await runOne(call);
      i++;
    }
  }

  for (const call of ignored) {
    results.set(
      call.id,
      toolResultMessage(call, 'ignored: send one tool call per step', { isError: true }),
    );
  }
  for (const call of duplicates) {
    results.set(
      call.id,
      toolResultMessage(call, 'duplicate of another call in this step — see its result; send each call once', {
        isError: true,
      }),
    );
  }

  return calls.map(
    (call) =>
      results.get(call.id) ?? toolResultMessage(call, '[interrupted by user]', { isError: true }),
  );
}

async function executeSingleCall(rt: TurnRuntime, call: ToolCall): Promise<ToolResultMessage> {
  rt.events.emit({ type: 'tool-start', call });
  const started = Date.now();

  const finish = (result: ToolResultMessage): ToolResultMessage => {
    const durationMs = Date.now() - started;
    result.meta = { ...result.meta, durationMs };
    rt.events.emit({ type: 'tool-end', callId: call.id, result, durationMs });
    return result;
  };

  if (call.parseError) {
    const hint = paramHint(rt, call.name);
    return finish(
      toolResultMessage(
        call,
        `Invalid JSON arguments for ${call.name}: ${call.parseError}. Re-send the call with valid JSON arguments.${hint ? ` ${hint}` : ''}`,
        { isError: true },
      ),
    );
  }

  const def = rt.tools.get(call.name);
  const exposed = new Set(rt.tools.exposedToolNames(rt.resolved.profile, rt.state.mode));
  if (!def || !exposed.has(call.name)) {
    const available = [...exposed].join(', ');
    let message: string;
    if (def && rt.state.mode === 'plan') {
      message = `${call.name} is not available in plan mode. Finish the plan and call exit_plan_mode first. Available tools: ${available}.`;
    } else if (def) {
      message = `${call.name} is not available for this model profile. Available tools: ${available}.`;
    } else {
      message = `Unknown tool "${call.name}".${suggestToolName(call.name, [...exposed])} Available tools: ${available}.`;
    }
    return finish(toolResultMessage(call, message, { isError: true }));
  }

  const parsed = def.schema.safeParse(call.args);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((iss) => `${iss.path.join('.') || 'args'}: ${iss.message}`)
      .join('; ');
    return finish(
      toolResultMessage(call, `Invalid arguments for ${call.name} — ${issues}. ${paramHint(rt, call.name)}`, {
        isError: true,
      }),
    );
  }

  let permitted: { allowed: boolean; feedback?: string };
  try {
    permitted = await rt.broker.check(call, def, rt.signal);
  } catch {
    permitted = { allowed: false };
  }
  if (!permitted.allowed) {
    const feedback = permitted.feedback ? ` Feedback: ${permitted.feedback}` : '';
    return finish(toolResultMessage(call, `User denied ${call.name}.${feedback}`, { isError: true }));
  }

  try {
    const ctx = {
      ...rt.toolContext,
      callId: call.id,
      onOutput: (chunk: string) => rt.events.emit({ type: 'tool-output', callId: call.id, chunk }),
    };
    const output = await def.run(ctx, parsed.data, rt.signal);
    return finish(
      toolResultMessage(call, output.content, {
        isError: output.isError,
        meta: output.meta,
      }),
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    log('error', 'tool crashed', { tool: call.name, error: message });
    return finish(toolResultMessage(call, `${call.name} failed: ${message}`, { isError: true }));
  }
}

function paramHint(rt: TurnRuntime, name: string): string {
  const def = rt.tools.get(name);
  if (!def) return '';
  try {
    const wire = rt.tools.wireTools(rt.resolved.profile, rt.state.mode).find((t) => t.name === name);
    const props = (wire?.parameters as { properties?: Record<string, unknown>; required?: string[] }) ?? {};
    const required = new Set(props.required ?? []);
    const params = Object.keys(props.properties ?? {})
      .map((p) => (required.has(p) ? p : `${p}?`))
      .join(', ');
    return `Expected: {${params}}`;
  } catch {
    return '';
  }
}

function suggestToolName(wrong: string, available: string[]): string {
  let best: string | null = null;
  let bestDist = 4;
  for (const name of available) {
    const d = levenshtein(wrong.toLowerCase(), name.toLowerCase());
    if (d < bestDist) {
      bestDist = d;
      best = name;
    }
  }
  return best ? ` Did you mean "${best}"?` : '';
}

function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  const dp = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = dp[0] as number;
    dp[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = dp[j] as number;
      dp[j] = Math.min(
        (dp[j] as number) + 1,
        (dp[j - 1] as number) + 1,
        prev + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
      prev = tmp;
    }
  }
  return dp[b.length] as number;
}
