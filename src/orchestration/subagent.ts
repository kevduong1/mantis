import type { MantisConfig } from '../config/schema.js';
import { AgentState } from '../engine/agent.js';
import { EventBus } from '../engine/events.js';
import { runTurn } from '../engine/loop.js';
import { userMessage } from '../engine/messages.js';
import { SteeringQueue } from '../engine/queue.js';
import { FileTracker } from '../engine/file-tracker.js';
import type { PermissionBroker } from '../permissions/broker.js';
import { buildSystemPrompt } from '../prompts/system.js';
import type { ProviderRegistry, ResolvedModel } from '../providers/registry.js';
import { sessionPath } from '../session/paths.js';
import { SessionStore } from '../session/store.js';
import { newSessionId } from '../session/paths.js';
import { ToolRegistry } from '../tools/registry.js';
import type { ToolContext } from '../tools/types.js';
import { Semaphore } from '../util/async.js';
import { shortId } from '../util/ids.js';
import { estimateTokens } from '../util/tokens.js';
import { tailTruncate } from '../tools/truncate.js';
import type { AgentDef } from './agent-defs.js';

const RESULT_TOKEN_CAP = 4000;
/** Tools never exposed to subagents (depth cap; plan flow is main-thread only). */
const SUBAGENT_EXCLUDED = new Set(['task', 'exit_plan_mode']);

export interface SubagentRunOptions {
  description: string;
  prompt: string;
  def: AgentDef;
  parentCallId: string;
  parentSessionId: string;
  cwd: string;
  config: MantisConfig;
  registry: ProviderRegistry;
  parentResolved: ResolvedModel;
  parentTools: ToolRegistry;
  broker: PermissionBroker;
  events: EventBus;
  buildToolContext(overrides: { fileTracker: FileTracker; setTodos: undefined }): ToolContext;
  signal: AbortSignal;
  limiter: Semaphore;
}

/**
 * Runs one subagent: fresh context seeded with the task prompt, its own
 * (hidden) session file, the parent's permission broker, and a wrapped event
 * stream. Returns the agent's final report text.
 */
export async function runSubagent(opts: SubagentRunOptions): Promise<string> {
  const release = await opts.limiter.acquire();
  const agentId = shortId(4);
  try {
    const resolved = opts.def.model ? opts.registry.resolve(opts.def.model) : opts.parentResolved;

    // Tool registry view: parent's tools minus exclusions, minus anything
    // outside the agent def's allowlist.
    const tools = new ToolRegistry();
    for (const name of opts.parentTools.names()) {
      if (SUBAGENT_EXCLUDED.has(name)) continue;
      if (opts.def.tools && !opts.def.tools.includes(name)) continue;
      const def = opts.parentTools.get(name);
      if (def) tools.register(def);
    }

    const sessionId = newSessionId();
    const store = new SessionStore(sessionPath(opts.cwd, sessionId));
    await store.append({
      t: 'meta',
      v: 1,
      id: sessionId,
      cwd: opts.cwd,
      model: resolved.ref,
      createdAt: new Date().toISOString(),
      engine: 'mantis@0.1.0',
      parent: { sessionId: opts.parentSessionId, toolCallId: opts.parentCallId },
    });

    const state = new AgentState(sessionId, store, 'ask', resolved.ref);
    await state.appendMessage(userMessage(opts.prompt));

    // Child events re-emit on the parent bus, wrapped.
    const childEvents = new EventBus();
    const off = childEvents.on((event) => {
      opts.events.emit({ type: 'subagent', agentId, parentCallId: opts.parentCallId, event });
    });

    const systemPrompt = await buildSystemPrompt({
      cwd: opts.cwd,
      modelRef: resolved.ref,
      profile: resolved.profile,
      mode: 'ask',
      subagent: { body: opts.def.body },
    });

    let steps = 0;
    const offSteps = childEvents.on((ev) => {
      if (ev.type === 'step-start') steps++;
    });

    try {
      const result = await runTurn({
        state,
        events: childEvents,
        resolved,
        tools,
        broker: opts.broker,
        config: opts.config,
        systemPrompt,
        signal: opts.signal,
        steering: new SteeringQueue(),
        toolContext: opts.buildToolContext({ fileTracker: new FileTracker(), setTodos: undefined }),
        maxSteps: opts.config.agents.maxSteps,
      });

      const finalText = lastAssistantText(state);
      await store.flush();

      // The child transcript is on disk either way — point at it so failures
      // can be introspected with /resume instead of dead-ending on a message.
      if (result.stopReason === 'aborted') {
        throw new Error(`interrupted (child session ${sessionId})`);
      }
      if (finalText.trim() === '') {
        const lastErr = lastToolError(state);
        throw new Error(
          `agent produced no report (stop: ${result.stopReason}` +
            `${lastErr ? `; last tool error — ${lastErr}` : ''}; inspect with /resume ${sessionId})`,
        );
      }
      const capped = tailTruncate(finalText, opts.def.resultCap ?? RESULT_TOKEN_CAP);
      const tokens = estimateTokens(finalText);
      return `${capped.text}${capped.truncated ? '\n[report truncated]' : ''}\n[agent ${opts.def.name}/${agentId} done: ${steps} steps, ~${Math.round(tokens / 100) / 10}k tokens, session ${sessionId}]`;
    } finally {
      off();
      offSteps();
    }
  } finally {
    release();
  }
}

function lastAssistantText(state: AgentState): string {
  for (let i = state.messages.length - 1; i >= 0; i--) {
    const m = state.messages[i];
    if (m?.role === 'assistant' && m.content.trim() !== '') return m.content;
  }
  return '';
}

/** Most recent failing tool result, one line, for no-report diagnostics. */
function lastToolError(state: AgentState): string | null {
  for (let i = state.messages.length - 1; i >= 0; i--) {
    const m = state.messages[i];
    if (m?.role === 'toolResult' && m.isError) {
      const firstLine = m.content.split('\n')[0] ?? '';
      return `${m.toolName}: ${firstLine.slice(0, 200)}`;
    }
  }
  return null;
}
