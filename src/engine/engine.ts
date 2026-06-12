import fs from 'node:fs/promises';
import path from 'node:path';
import { BUILTIN_COMMANDS } from '../commands/builtins.js';
import { loadCustomCommands } from '../commands/custom.js';
import { CommandRegistry } from '../commands/registry.js';
import type { CommandApi } from '../commands/types.js';
import { CompactionController } from '../compaction/policy.js';
import { setAuthKey } from '../config/auth.js';
import { loadConfig, type DeepPartial } from '../config/load.js';
import type { MantisConfig } from '../config/schema.js';
import { setConfigValue } from '../config/write.js';
import { loadAgentDefs, type AgentDef } from '../orchestration/agent-defs.js';
import { runSubagent } from '../orchestration/subagent.js';
import { PermissionBroker, type AskHandler } from '../permissions/broker.js';
import { buildSystemPrompt } from '../prompts/system.js';
import { ProviderRegistry, type AdapterFactory, type ResolvedModel } from '../providers/registry.js';
import { saveArtifact } from '../session/artifacts.js';
import { listSessions } from '../session/list.js';
import { logPath, newSessionId, planPath, sessionPath } from '../session/paths.js';
import { rebuildSession } from '../session/resume.js';
import { SessionStore } from '../session/store.js';
import { bashTool } from '../tools/bash.js';
import { DefaultDiscovery, type FileDiscoveryBackend } from '../tools/discovery/index.js';
import { editTool } from '../tools/edit.js';
import { editLinesTool } from '../tools/edit-lines.js';
import { globTool } from '../tools/glob.js';
import { grepTool } from '../tools/grep.js';
import { outlineTool } from '../tools/outline.js';
import { exitPlanModeTool } from '../tools/plan.js';
import { readTool } from '../tools/read.js';
import { ToolRegistry } from '../tools/registry.js';
import { taskTool } from '../tools/task.js';
import { todoTool } from '../tools/todo.js';
import { buildToolDocs } from '../providers/prompted-codec.js';
import { buildRepoMap } from '../tools/discovery/repo-map.js';
import { contextPackBudget, repoMapBudget, tailTruncate, toolResultBudget } from '../tools/truncate.js';
import type { ToolContext } from '../tools/types.js';
import { writeTool } from '../tools/write.js';
import { Semaphore } from '../util/async.js';
import { ensureDir } from '../util/fsx.js';
import { gitChangedFiles, gitHead } from '../util/git.js';
import { shortId } from '../util/ids.js';
import { initLog, log } from '../util/log.js';
import { estimateTokens } from '../util/tokens.js';
import { AgentState } from './agent.js';
import { runChecks } from './checks.js';
import { EventBus, type AgentEvent, type PermissionDecision, type PermissionMode, type SessionSummary } from './events.js';
import { FileTracker } from './file-tracker.js';
import { runTurn } from './loop.js';
import { userMessage, type TodoItem } from './messages.js';
import { SteeringQueue } from './queue.js';

export interface EngineOptions {
  cwd?: string;
  /** "provider/model" ref; defaults to config.defaultModel. */
  model?: string;
  /** Resume a session by id, or 'latest' for the most recent. */
  resume?: string;
  mode?: PermissionMode;
  configOverrides?: DeepPartial<MantisConfig>;
  /** Headless permission decisions (benchmarks, tests). Omit for event-based asks. */
  permissionHandler?: AskHandler;
  /** Test seam: inject fake provider adapters. */
  adapterFactory?: AdapterFactory;
  /** Skip JSONL persistence entirely (subagent scratch runs, some tests). */
  ephemeral?: boolean;
}

export interface EngineState {
  sessionId: string;
  cwd: string;
  model: string;
  mode: PermissionMode;
  todos: TodoItem[];
  title?: string;
  turnActive: boolean;
}

export async function createEngine(opts: EngineOptions = {}): Promise<Engine> {
  const cwd = path.resolve(opts.cwd ?? process.cwd());
  const { config, warnings } = await loadConfig({ cwd, overrides: opts.configOverrides });
  initLog(logPath());

  const registry = new ProviderRegistry(config, opts.adapterFactory);
  const modelRef = opts.model ?? config.defaultModel;
  const resolved = registry.resolve(modelRef);

  // --- session: resume or create -------------------------------------------
  let sessionId: string;
  let store: SessionStore | null = null;
  let resumed = false;
  let hydrate: Parameters<AgentState['hydrate']>[0] | null = null;
  let mode: PermissionMode = opts.mode ?? config.permissions.mode;
  let actualResolved = resolved;

  if (opts.resume) {
    const sessions = await listSessions(cwd);
    const target =
      opts.resume === 'latest' ? sessions[0] : sessions.find((s) => s.id === opts.resume || s.id.endsWith(opts.resume as string));
    if (!target) {
      throw new Error(
        opts.resume === 'latest'
          ? 'no sessions found for this project'
          : `session "${opts.resume}" not found`,
      );
    }
    const { entries, warnings: readWarnings } = await SessionStore.read(target.path);
    warnings.push(...readWarnings);
    const rebuilt = rebuildSession(entries);
    sessionId = target.id;
    store = new SessionStore(target.path);
    hydrate = {
      messages: rebuilt.messages,
      msgIds: rebuilt.msgIds,
      todos: rebuilt.todos,
      nextMsgSeq: rebuilt.nextMsgSeq,
      title: rebuilt.title,
    };
    if (!opts.mode && rebuilt.mode) mode = rebuilt.mode;
    if (!opts.model && rebuilt.model) actualResolved = registry.resolve(rebuilt.model);
    resumed = true;
  } else {
    sessionId = newSessionId();
    if (!opts.ephemeral) {
      store = new SessionStore(sessionPath(cwd, sessionId));
      await store.append({
        t: 'meta',
        v: 1,
        id: sessionId,
        cwd,
        model: actualResolved.ref,
        createdAt: new Date().toISOString(),
        engine: 'mantis@0.1.0',
      });
    }
  }

  const engine = new Engine({
    cwd,
    config,
    registry,
    resolved: actualResolved,
    sessionId,
    store,
    mode,
    resumed,
    permissionHandler: opts.permissionHandler,
  });
  // Tier-a pruning is in-memory only; the next turn's beforeStep re-derives it
  // from the same thresholds if the resumed context is still under pressure.
  if (hydrate) engine.stateRef.hydrate(hydrate);
  await engine.loadCommands();
  await engine.loadAgentDefs();
  await engine.refreshSystemPrompt();

  for (const w of warnings) engine.events.emit({ type: 'status', level: 'warn', message: w });
  log('info', 'engine created', { sessionId, model: actualResolved.ref, resumed });
  return engine;
}

export class Engine {
  readonly events = new EventBus();
  stateRef: AgentState;
  readonly cwd: string;

  private config: MantisConfig;
  private registry: ProviderRegistry;
  private resolved: ResolvedModel;
  private store: SessionStore | null;
  private broker: PermissionBroker;
  private tools = new ToolRegistry();
  private commands = new CommandRegistry();
  private discovery: FileDiscoveryBackend;
  private fileTracker = new FileTracker();
  private steering = new SteeringQueue();
  private compaction!: CompactionController;
  private agentLimiter: Semaphore;
  private agentDefs = new Map<string, AgentDef>();
  private engineAbort = new AbortController();
  private turnAbort: AbortController | null = null;
  private turnChain: Promise<unknown> = Promise.resolve();
  private turnActive = false;
  private systemPrompt = '';
  private resumed: boolean;
  private currentSessionId: string;
  /** Cached repo orientation map; rebuilt when git HEAD moves. */
  private orientationCache: { text: string; gitHead: string | null } | null = null;
  private schemaTokensCache: { key: string; tokens: number } | null = null;
  /** One-time warning when compaction.model fails to resolve. */
  private summarizerWarned = false;
  /** git HEAD as of the previous turn; undefined = not yet sampled. */
  private lastGitHead: string | null | undefined;
  /** Mode to restore when leaving plan mode. */
  private prePlanMode: PermissionMode | null = null;

  constructor(deps: {
    cwd: string;
    config: MantisConfig;
    registry: ProviderRegistry;
    resolved: ResolvedModel;
    sessionId: string;
    store: SessionStore | null;
    mode: PermissionMode;
    resumed: boolean;
    permissionHandler?: AskHandler;
  }) {
    this.cwd = deps.cwd;
    this.config = deps.config;
    this.registry = deps.registry;
    this.resolved = deps.resolved;
    this.currentSessionId = deps.sessionId;
    this.store = deps.store;
    this.resumed = deps.resumed;
    this.discovery = new DefaultDiscovery(deps.cwd);
    this.stateRef = new AgentState(deps.sessionId, deps.store, deps.mode, deps.resolved.ref);

    this.broker = new PermissionBroker({
      mode: deps.mode,
      cwd: deps.cwd,
      allow: deps.config.permissions.allow,
      deny: deps.config.permissions.deny,
      askHandler: deps.permissionHandler,
      events: {
        onRequest: (request) => this.events.emit({ type: 'permission-request', request }),
        onResolved: (id, behavior) => this.events.emit({ type: 'permission-resolved', id, behavior }),
      },
    });

    this.tools.register(readTool);
    this.tools.register(writeTool);
    this.tools.register(editTool);
    this.tools.register(editLinesTool);
    this.tools.register(bashTool);
    this.tools.register(grepTool);
    this.tools.register(globTool);
    this.tools.register(outlineTool);
    this.tools.register(todoTool);
    this.tools.register(exitPlanModeTool);
    this.tools.register(taskTool);

    this.agentLimiter = new Semaphore(deps.config.agents.maxConcurrency);
    this.compaction = this.makeCompactionController();
  }

  /** Loads agent-type definitions (called by createEngine). */
  async loadAgentDefs(): Promise<void> {
    this.agentDefs = await loadAgentDefs(this.cwd);
  }

  setAgentMaxConcurrency(n: number): void {
    this.config.agents.maxConcurrency = Math.max(1, n);
    this.agentLimiter.setPermits(this.config.agents.maxConcurrency);
  }

  private async runSubagentImpl(opts: {
    description: string;
    prompt: string;
    agent?: string;
    parentCallId?: string;
  }): Promise<string> {
    const def = this.agentDefs.get(opts.agent ?? 'general');
    if (!def) {
      const known = [...this.agentDefs.keys()].join(', ');
      throw new Error(`unknown agent type "${opts.agent}" (available: ${known})`);
    }
    return runSubagent({
      description: opts.description,
      prompt: opts.prompt,
      def,
      parentCallId: opts.parentCallId ?? 'unknown',
      parentSessionId: this.currentSessionId,
      cwd: this.cwd,
      config: this.config,
      registry: this.registry,
      parentResolved: this.resolved,
      parentTools: this.tools,
      broker: this.broker,
      events: this.events,
      buildToolContext: (overrides) => ({
        ...this.buildToolContext(),
        fileTracker: overrides.fileTracker,
        setTodos: undefined,
        runSubagent: undefined, // depth cap: children cannot spawn
        submitPlan: undefined,
      }),
      signal: this.turnAbort?.signal ?? this.engineAbort.signal,
      limiter: this.agentLimiter,
    });
  }

  private makeCompactionController(): CompactionController {
    return new CompactionController({
      events: this.events,
      getState: () => this.stateRef,
      getResolved: () => this.resolved,
      getSummarizer: () => {
        const ref = this.resolved.profile.compaction?.model ?? this.config.compaction.model;
        if (ref) {
          try {
            return this.registry.resolve(ref);
          } catch (err) {
            if (!this.summarizerWarned) {
              this.summarizerWarned = true;
              this.events.emit({
                type: 'status',
                level: 'warn',
                message: `compaction.model "${ref}" failed to resolve (${err instanceof Error ? err.message : String(err)}) — summarizing with the session model`,
              });
            }
          }
        }
        return this.resolved;
      },
      getSystemPrompt: () => this.systemPrompt,
      getOrientation: () => this.orientationCache?.text ?? null,
      getToolSchemaTokens: () => this.toolSchemaTokens(),
      thresholds: () => ({
        warnRatio: this.resolved.profile.compaction?.warnRatio ?? this.config.compaction.warnRatio,
        pruneRatio: this.resolved.profile.compaction?.pruneRatio ?? this.config.compaction.pruneRatio,
        triggerRatio: this.resolved.profile.compaction?.triggerRatio ?? this.config.compaction.triggerRatio,
        keepLastMessages:
          this.resolved.profile.compaction?.keepLastMessages ?? this.config.compaction.keepLastMessages,
      }),
    });
  }

  get sessionId(): string {
    return this.currentSessionId;
  }

  /** Registers built-in + user-defined commands (called by createEngine). */
  async loadCommands(): Promise<void> {
    this.commands = new CommandRegistry();
    for (const cmd of BUILTIN_COMMANDS) this.commands.register(cmd);
    for (const cmd of await loadCustomCommands(this.cwd)) {
      if (!this.commands.get(cmd.name)) this.commands.register(cmd);
    }
  }

  /** Command names + descriptions (UI autocomplete). */
  commandList(): Array<{ name: string; description: string }> {
    return this.commands.list();
  }

  on(fn: (ev: AgentEvent) => void): () => void {
    return this.events.on(fn);
  }

  /** Independent AsyncIterable over events (headless consumption). */
  eventStream(): AsyncIterableIterator<AgentEvent> & { close(): void } {
    return this.events.events();
  }

  /**
   * Main entry: user text or a /command. Resolves when the input has been
   * fully handled (turn complete, or queued into an active turn).
   */
  async handleInput(text: string): Promise<void> {
    const trimmed = text.trim();
    if (trimmed === '') return;

    if (trimmed.startsWith('/')) {
      const result = await this.commands.execute(trimmed, this.commandApi());
      if (result === null) {
        // not actually a command shape — treat as a prompt
      } else if (result.kind === 'prompt') {
        await this.dispatchPrompt(result.text);
        return;
      } else {
        this.events.emit({ type: 'command-result', result });
        return;
      }
    }

    await this.dispatchPrompt(trimmed);
  }

  private async dispatchPrompt(text: string): Promise<void> {
    if (this.turnActive) {
      this.steering.push(text);
      this.events.emit({ type: 'status', level: 'info', message: 'message queued for the current turn' });
      return;
    }
    await this.runUserTurn(text);
  }

  private commandApi(): CommandApi {
    return {
      cwd: this.cwd,
      config: this.config,
      engineState: () => ({
        sessionId: this.currentSessionId,
        model: this.resolved.ref,
        mode: this.stateRef.mode,
        todos: this.stateRef.todos,
        title: this.stateRef.title,
      }),
      setMode: (mode) => this.setMode(mode),
      setModel: (ref) => this.setModel(ref),
      newSession: () => this.newSession(),
      listSessions: () => this.listSessions(),
      resumeSession: (id) => this.resumeSession(id),
      setConfigValue: (scope, key, value) => setConfigValue(scope, this.cwd, key, value),
      setApiKey: (provider, key) => this.setApiKey(provider, key),
      contextBreakdown: () => this.contextBreakdown(),
      compact: (instructions) => this.compact(instructions),
      explore: (question) => this.explore(question),
      setAgentMaxConcurrency: (n) => this.setAgentMaxConcurrency(n),
      agentInfo: () => ({
        maxConcurrency: this.config.agents.maxConcurrency,
        defs: [...this.agentDefs.values()].map((d) => ({ name: d.name, description: d.description })),
      }),
      commands: () => this.commands.list(),
    };
  }

  /**
   * Harness-driven exploration (/explore): run locator → code-reader subagents
   * deterministically and append their digest as a context pack. The engine
   * orchestrates, so this works even when the model's tier has no task tool.
   */
  async explore(question: string): Promise<{ packTokens: number }> {
    if (this.turnActive) {
      throw new Error('a turn is running — wait for it to finish (or press esc) before exploring');
    }
    const q = question.trim();
    if (q === '') throw new Error('usage: /explore <question>');

    this.events.emit({ type: 'status', level: 'info', message: 'exploring: locating relevant files…' });
    const locations = await this.runSubagentImpl({
      description: 'locate relevant files',
      prompt: q,
      agent: 'locator',
      parentCallId: 'explore',
    });
    this.events.emit({ type: 'status', level: 'info', message: 'exploring: reading the findings…' });
    const findings = await this.runSubagentImpl({
      description: 'answer with citations',
      prompt: `${q}\n\nStart from these locations:\n${locations}`,
      agent: 'code-reader',
      parentCallId: 'explore',
    });

    const profile = this.resolved.profile;
    const usable = profile.contextWindow - profile.maxOutputTokens - estimateTokens(this.systemPrompt) - this.toolSchemaTokens();
    const budget = contextPackBudget(Math.max(usable, 4000));
    const locPart = tailTruncate(locations, Math.round(budget * 0.3));
    const findPart = tailTruncate(findings, Math.round(budget * 0.6));
    const pack = [
      `[context pack for: ${q}]`,
      'LOCATIONS:',
      locPart.text,
      'FINDINGS:',
      findPart.text,
      '[generated by explorer agents — verify before editing]',
    ].join('\n');
    await this.stateRef.appendMessage(userMessage(pack, { synthetic: true, contextPack: true }));
    return { packTokens: estimateTokens(pack) };
  }

  /** Manual /compact. */
  async compact(instructions?: string): Promise<void> {
    if (this.turnActive) {
      throw new Error('a turn is running — wait for it to finish (or press esc) before compacting');
    }
    if (this.stateRef.messages.length < 2) {
      throw new Error('nothing to compact yet');
    }
    const result = await this.compaction.compact(this.engineAbort.signal, 'manual', instructions);
    if (!result.ok) throw new Error(result.error ?? 'compaction failed');
  }

  private contextBreakdown(): { usedTokens: number; budgetTokens: number; sections: Array<[string, number]> } {
    const { usedTokens, budgetTokens } = this.compaction.usage();
    const system = estimateTokens(this.systemPrompt);
    const schemas = this.toolSchemaTokens();
    const messages = Math.max(0, usedTokens - system - schemas);
    return {
      usedTokens,
      budgetTokens,
      sections: [
        ['system prompt', system],
        ['tool schemas', schemas],
        ['messages', messages],
        ['free', Math.max(0, budgetTokens - usedTokens)],
      ],
    };
  }

  /** Start a fresh session; the previous transcript stays on disk. */
  async newSession(): Promise<{ sessionId: string }> {
    await this.store?.flush();
    const sessionId = newSessionId();
    this.currentSessionId = sessionId;
    this.store = new SessionStore(sessionPath(this.cwd, sessionId));
    await this.store.append({
      t: 'meta',
      v: 1,
      id: sessionId,
      cwd: this.cwd,
      model: this.resolved.ref,
      createdAt: new Date().toISOString(),
      engine: 'mantis@0.1.0',
    });
    this.stateRef = new AgentState(sessionId, this.store, this.stateRef.mode, this.resolved.ref);
    this.fileTracker = new FileTracker();
    this.compaction = this.makeCompactionController();
    this.events.emit({ type: 'session', sessionId, model: this.resolved.ref, cwd: this.cwd, resumed: false });
    this.events.emit({ type: 'todos', todos: [] });
    return { sessionId };
  }

  /** Estimated per-request overhead of tool schemas (native) or docs (prompted). */
  private toolSchemaTokens(): number {
    const profile = this.resolved.profile;
    const key = `${this.resolved.ref}:${this.stateRef.mode}`;
    if (this.schemaTokensCache?.key === key) return this.schemaTokensCache.tokens;
    let tokens = 900;
    try {
      const wire = this.tools.wireTools(profile, this.stateRef.mode);
      tokens =
        profile.toolMode === 'prompted' ? estimateTokens(buildToolDocs(wire)) : estimateTokens(JSON.stringify(wire));
    } catch {
      // keep the fallback constant
    }
    this.schemaTokensCache = { key, tokens };
    return tokens;
  }

  /**
   * Repo orientation map, memoized per git HEAD. Message-injected (never the
   * system prompt) so it costs nothing per-request and compacts away.
   */
  private async orientationText(signal: AbortSignal): Promise<string | null> {
    if (!this.config.orientation.autoOrient) return null;
    const head = await gitHead(this.cwd);
    this.lastGitHead = head;
    if (this.orientationCache && this.orientationCache.gitHead === head) return this.orientationCache.text;
    const profile = this.resolved.profile;
    const usable = Math.max(
      4000,
      profile.contextWindow - profile.maxOutputTokens - estimateTokens(this.systemPrompt) - this.toolSchemaTokens(),
    );
    // Clamp config overrides: an oversized mapTokens on a small model would
    // wedge turn 1 with the map alone.
    const budget = Math.min(this.config.orientation.mapTokens ?? repoMapBudget(usable), Math.round(usable * 0.1));
    try {
      const map = await buildRepoMap({ cwd: this.cwd, discovery: this.discovery, budgetTokens: budget, signal });
      if (!map) return null;
      this.orientationCache = { text: map.text, gitHead: head };
      return map.text;
    } catch {
      return null;
    }
  }

  /**
   * One-shot notice when git HEAD moved between turns (branch switch, external
   * commit, or the model's own commits): the model's mental map of files read
   * earlier is stale. The per-file freshness guard in edit stays the backstop.
   */
  private async headChangeNotice(): Promise<string | null> {
    const head = await gitHead(this.cwd);
    const prev = this.lastGitHead;
    this.lastGitHead = head;
    if (prev === undefined || prev === head) return null;
    if (prev === null || head === null) return null; // entered/left repo state — nothing to diff
    const files = await gitChangedFiles(this.cwd, prev, head);
    if (!files || files.length === 0) return null;
    const list = tailTruncate(files.join('\n'), 150);
    return (
      `[git HEAD moved ${prev.slice(0, 7)} → ${head.slice(0, 7)} since the last turn — changed files:\n` +
      `${list.text}\nRe-read these before relying on earlier reads.]`
    );
  }

  private async runUserTurn(text: string): Promise<void> {
    const run = async () => {
      // Loop so steering input that arrived during the final step starts a
      // follow-up turn without re-entering the turn chain (which would deadlock).
      let next: string | null = text;
      while (next !== null && !this.engineAbort.signal.aborted) {
        this.turnActive = true;
        const { controller } = this.linkTurnAbort();
        try {
          if (this.stateRef.messages.length === 0) {
            const map = await this.orientationText(controller.signal);
            if (map) {
              await this.stateRef.appendMessage(
                userMessage(`[repo orientation — generated by the harness]\n${map}`, {
                  synthetic: true,
                  orientation: true,
                }),
              );
            }
          } else {
            const notice = await this.headChangeNotice();
            if (notice) await this.stateRef.appendMessage(userMessage(notice, { synthetic: true }));
          }
          await this.stateRef.appendMessage(userMessage(next));
          await runTurn({
            state: this.stateRef,
            events: this.events,
            resolved: this.resolved,
            tools: this.tools,
            broker: this.broker,
            config: this.config,
            systemPrompt: this.systemPrompt,
            signal: controller.signal,
            steering: this.steering,
            toolContext: this.buildToolContext(),
            beforeStep: (signal) => this.compaction.beforeStep(signal),
            onStepUsage: (usage, count) => this.compaction.recordUsage(usage, count),
            ...(this.config.checks.length > 0
              ? { runChecks: (signal: AbortSignal) => runChecks(this.cwd, this.config.checks, signal) }
              : {}),
          });
          void this.maybeGenerateTitle(next);
        } finally {
          this.turnActive = false;
          this.turnAbort = null;
        }
        const leftovers = this.steering.drain();
        next = leftovers.length > 0 ? leftovers.join('\n') : null;
      }
    };
    this.turnChain = this.turnChain.then(run, run);
    await this.turnChain;
  }

  private linkTurnAbort(): { controller: AbortController } {
    const controller = new AbortController();
    if (this.engineAbort.signal.aborted) controller.abort();
    else this.engineAbort.signal.addEventListener('abort', () => controller.abort(), { once: true });
    this.turnAbort = controller;
    return { controller };
  }

  private buildToolContext(): ToolContext {
    const profile = this.resolved.profile;
    const usable =
      profile.contextWindow - profile.maxOutputTokens - estimateTokens(this.systemPrompt) - this.toolSchemaTokens();
    return {
      cwd: this.cwd,
      limits: {
        maxToolResultTokens: profile.limits?.toolResultTokens ?? toolResultBudget(Math.max(usable, 4000)),
        readLines: profile.limits?.readLines ?? 1000,
      },
      fileTracker: this.fileTracker,
      discovery: this.discovery,
      saveArtifact: (prefix, content) => saveArtifact(this.cwd, this.currentSessionId, prefix, content),
      setTodos: (todos) => {
        void this.stateRef.setTodos(todos);
        this.events.emit({ type: 'todos', todos });
      },
      submitPlan: (plan) => this.submitPlan(plan),
      runSubagent: (opts) => this.runSubagentImpl(opts),
    };
  }

  /** exit_plan_mode flow: persist the plan, raise approval, switch modes. */
  private async submitPlan(plan: string): Promise<string> {
    const file = planPath(this.cwd, this.currentSessionId);
    await ensureDir(path.dirname(file));
    await fs.writeFile(file, plan, 'utf8');
    await this.store?.append({ t: 'plan', ts: Date.now(), path: file, status: 'created' });
    this.events.emit({ type: 'plan', phase: 'submitted', path: file });

    const decision = await this.broker.ask(
      {
        id: shortId(8),
        kind: 'plan',
        summary: 'approve this plan?',
        detail: plan,
        options: [
          { id: 'allow', label: 'Approve' },
          { id: 'allow-always', label: 'Approve + auto-accept edits' },
          { id: 'deny', label: 'Keep planning' },
        ],
      },
      this.turnAbort?.signal ?? this.engineAbort.signal,
    );

    if (decision.behavior === 'allow') {
      const nextMode: PermissionMode = decision.remember ? 'auto' : this.prePlanMode ?? 'ask';
      this.prePlanMode = null;
      await this.setMode(nextMode);
      await this.store?.append({ t: 'plan', ts: Date.now(), path: file, status: 'approved' });
      this.events.emit({ type: 'plan', phase: 'approved', path: file });
      return `Plan approved (saved to ${file}). Implement it now.`;
    }

    await this.store?.append({ t: 'plan', ts: Date.now(), path: file, status: 'rejected' });
    this.events.emit({ type: 'plan', phase: 'rejected', path: file, feedback: decision.feedback });
    const feedback = decision.feedback && decision.feedback !== 'cancelled' ? ` Feedback: ${decision.feedback}` : '';
    return `Plan not approved.${feedback} Revise the plan based on what you know and call exit_plan_mode again, or ask the user what to change.`;
  }

  /** One-shot title request after the first turn; silent on failure. */
  private async maybeGenerateTitle(firstText: string): Promise<void> {
    if (!this.config.sessionTitles || this.stateRef.title || this.store === null) return;
    try {
      let title = '';
      const req = {
        model: this.resolved.modelId,
        system: 'Reply with a 3-8 word title for this coding session. Plain text only.',
        messages: [userMessage(firstText.slice(0, 500))],
        maxTokens: 24,
      };
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 20_000);
      try {
        for await (const ev of this.resolved.adapter.stream(req, controller.signal)) {
          if (ev.type === 'text') title += ev.delta;
        }
      } finally {
        clearTimeout(timer);
      }
      title = title.trim().replace(/^["']|["']$/g, '').replace(/\s+/g, ' ').slice(0, 80);
      if (title) await this.stateRef.setTitle(title);
    } catch {
      // titles are best-effort
    }
  }

  cancel(): void {
    this.turnAbort?.abort();
  }

  respondPermission(id: string, decision: PermissionDecision): boolean {
    return this.broker.respond(id, decision);
  }

  async setMode(mode: PermissionMode): Promise<void> {
    if (mode === 'plan' && this.stateRef.mode !== 'plan') {
      this.prePlanMode = this.stateRef.mode;
    }
    this.broker.setMode(mode);
    await this.stateRef.setMode(mode);
    await this.refreshSystemPrompt();
    this.events.emit({ type: 'mode', mode });
  }

  /** Switch to another session in place (used by /resume). */
  async resumeSession(id: string): Promise<void> {
    if (this.turnActive) throw new Error('cannot switch sessions while a turn is running');
    const sessions = await listSessions(this.cwd);
    const target = sessions.find((s) => s.id === id || s.id.endsWith(id));
    if (!target) throw new Error(`session "${id}" not found`);
    if (target.id === this.currentSessionId) return;

    await this.store?.flush();
    const { entries, warnings } = await SessionStore.read(target.path);
    const rebuilt = rebuildSession(entries);

    this.currentSessionId = target.id;
    this.store = new SessionStore(target.path);
    this.stateRef = new AgentState(target.id, this.store, rebuilt.mode ?? this.stateRef.mode, this.resolved.ref);
    this.stateRef.hydrate({
      messages: rebuilt.messages,
      msgIds: rebuilt.msgIds,
      todos: rebuilt.todos,
      nextMsgSeq: rebuilt.nextMsgSeq,
      title: rebuilt.title,
    });
    if (rebuilt.model) {
      try {
        this.resolved = this.registry.resolve(rebuilt.model);
      } catch {
        // keep the current model when the session's model is gone
      }
    }
    this.fileTracker = new FileTracker();
    this.compaction = this.makeCompactionController();
    this.broker.setMode(this.stateRef.mode);
    await this.refreshSystemPrompt();

    for (const w of warnings) this.events.emit({ type: 'status', level: 'warn', message: w });
    this.events.emit({
      type: 'session',
      sessionId: target.id,
      model: this.resolved.ref,
      cwd: this.cwd,
      resumed: true,
    });
    this.events.emit({ type: 'todos', todos: this.stateRef.todos });
    this.events.emit({ type: 'model', model: this.resolved.ref });
    this.events.emit({ type: 'mode', mode: this.stateRef.mode });
  }

  async setModel(ref: string): Promise<void> {
    this.resolved = this.registry.resolve(ref);
    await this.stateRef.setModel(this.resolved.ref);
    await this.refreshSystemPrompt();
    this.events.emit({ type: 'model', model: this.resolved.ref });
  }

  /** Save (or clear) a provider API key and make it effective immediately. */
  async setApiKey(provider: string, key: string | null): Promise<{ file: string; replaced: boolean }> {
    const entry = this.config.providers[provider];
    if (!entry) {
      const known = Object.keys(this.config.providers).join(', ');
      throw new Error(`unknown provider "${provider}" (configured: ${known})`);
    }
    const result = await setAuthKey(provider, key);
    if (key === null) delete entry.apiKey;
    else entry.apiKey = key;
    this.registry.invalidate(provider);
    if (this.resolved.providerId === provider) {
      this.resolved = this.registry.resolve(this.resolved.ref);
    }
    return result;
  }

  async refreshSystemPrompt(): Promise<void> {
    this.systemPrompt = await buildSystemPrompt({
      cwd: this.cwd,
      modelRef: this.resolved.ref,
      profile: this.resolved.profile,
      mode: this.stateRef.mode,
      toolNames: this.tools.profileToolNames(this.resolved.profile),
    });
  }

  listSessions(): Promise<SessionSummary[]> {
    return listSessions(this.cwd);
  }

  state(): EngineState {
    return {
      sessionId: this.sessionId,
      cwd: this.cwd,
      model: this.resolved.ref,
      mode: this.stateRef.mode,
      todos: this.stateRef.todos,
      title: this.stateRef.title,
      turnActive: this.turnActive,
    };
  }

  get modelInfo(): ResolvedModel {
    return this.resolved;
  }

  async dispose(): Promise<void> {
    this.engineAbort.abort();
    await this.store?.flush();
  }
}
