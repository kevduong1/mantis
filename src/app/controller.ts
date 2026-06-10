import type { AgentEvent, PermissionDecision, SessionSummary } from '../engine/events.js';
import type { TodoItem } from '../engine/messages.js';
import type { CompletionProvider } from '../tui/components/autocomplete.js';
import { SelectList } from '../tui/components/select-list.js';
import { Spinner } from '../tui/components/spinner.js';
import { renderMarkdown } from '../tui/markdown/markdown.js';
import type { Key } from '../tui/term/keys.js';
import { wrapAnsi } from '../tui/text/wrap.js';
import { TUI, type LiveHandle } from '../tui/tui.js';
import type { HistoryStore } from './history.js';
import { AssistantStreamView } from './views/assistant-stream.js';
import { InputBox } from './views/input-box.js';
import { PermissionPrompt } from './views/permission.js';
import { StatusBar } from './views/status-bar.js';
import { TodoPanel } from './views/todo-panel.js';
import { ToolCallView, toolResultLines } from './views/tool-call.js';

/** Structural slice of Engine the controller needs (gallery fakes this). */
export interface ControllerEngine {
  on(fn: (ev: AgentEvent) => void): () => void;
  handleInput(text: string): Promise<void>;
  cancel(): void;
  respondPermission(id: string, decision: PermissionDecision): boolean;
  state(): { model: string; mode: string; turnActive: boolean; todos: TodoItem[]; sessionId: string };
  commandList?(): Array<{ name: string; description: string }>;
  dispose(): Promise<void>;
}

/** Maps engine events onto TUI components and owns the global key policy. */
export class AppController {
  private tui: TUI;
  private inputBox: InputBox;
  private statusBar = new StatusBar();
  private todoPanel = new TodoPanel();
  private todoHandle: LiveHandle | null = null;
  private inputHandle!: LiveHandle;
  private statusHandle!: LiveHandle;

  private stream: { view: AssistantStreamView; handle: LiveHandle } | null = null;
  private toolViews = new Map<string, { view: ToolCallView; handle: LiveHandle }>();
  private spinner: { view: Spinner; handle: LiveHandle } | null = null;
  private permission: { id: string; handle: LiveHandle; view: PermissionPrompt } | null = null;
  private lastCtrlC = 0;
  private offEngine: (() => void) | null = null;

  constructor(
    private engine: ControllerEngine,
    opts: { tui?: TUI; history?: HistoryStore; extraCompleters?: CompletionProvider[] } = {},
  ) {
    this.tui = opts.tui ?? new TUI();
    this.inputBox = new InputBox({
      onSubmit: (text) => this.submit(text),
      history: opts.history,
      placeholder: 'describe a task… (/help for commands, @ for files)',
      providers: [this.slashCommandProvider(), ...(opts.extraCompleters ?? [])],
    });
  }

  private get editor() {
    return this.inputBox.editor;
  }

  private slashCommandProvider(): CompletionProvider {
    return {
      match: (before, lineIndex) => {
        if (lineIndex !== 0) return null;
        const m = /^\/([a-zA-Z0-9_-]*)$/.exec(before);
        return m ? { start: 0, query: m[1] as string } : null;
      },
      complete: (query) => {
        const commands = this.engine.commandList?.() ?? [];
        void query;
        return commands.map((c) => ({ value: `/${c.name} `, label: `/${c.name}`, detail: c.description }));
      },
    };
  }

  start(): void {
    this.inputHandle = this.tui.addLive(this.inputBox, { focus: true });
    this.statusHandle = this.tui.addLive(this.statusBar);
    const st = this.engine.state();
    this.statusBar.update({ model: st.model, mode: st.mode });

    this.tui.onGlobalKey((ev) => this.globalKey(ev));
    this.offEngine = this.engine.on((ev) => this.onEvent(ev));
    this.tui.start();

    const t = this.tui.theme;
    this.tui.commit([
      t.accent('mantis') + t.dim(` · ${st.model} · ${st.sessionId}`),
      t.dim(`mode ${st.mode} · enter sends · \\+enter newline · esc cancels · ctrl+c twice quits`),
      '',
    ]);
  }

  async quit(code = 0): Promise<never> {
    this.offEngine?.();
    this.tui.stop('bye');
    await this.engine.dispose().catch(() => {});
    process.exit(code);
  }

  // ---- input ------------------------------------------------------------------

  private submit(text: string): void {
    const t = this.tui.theme;
    const trimmed = text.trim();
    if (trimmed === '/exit' || trimmed === '/quit') {
      void this.quit();
      return;
    }
    this.tui.commit(['', ...wrapAnsi(t.userEcho(`${t.glyphs.promptArrow} ${text}`), this.tui.width)]);
    this.engine.handleInput(text).catch((err) => {
      this.commitError(err instanceof Error ? err.message : String(err));
    });
  }

  private globalKey(ev: Key): boolean {
    if (ev.kind !== 'key') return false;

    if (ev.name === 'escape') {
      if (this.engine.state().turnActive) {
        this.engine.cancel();
        this.statusBar.flashHint('cancelling…');
      }
      return true;
    }
    if (ev.name === 'c' && ev.ctrl) {
      if (!this.editor.isEmpty) {
        this.editor.clear();
        return true;
      }
      if (this.engine.state().turnActive) {
        this.engine.cancel();
        this.statusBar.flashHint('turn cancelled · ctrl+c again to quit');
        this.lastCtrlC = Date.now();
        return true;
      }
      if (Date.now() - this.lastCtrlC < 1500) {
        void this.quit();
        return true;
      }
      this.lastCtrlC = Date.now();
      this.statusBar.flashHint('ctrl+c again to quit');
      return true;
    }
    if (ev.name === 'd' && ev.ctrl && this.editor.isEmpty) {
      void this.quit();
      return true;
    }
    if (ev.name === 'l' && ev.ctrl) {
      this.tui.hardRepaint();
      return true;
    }
    return false;
  }

  // ---- engine events ---------------------------------------------------------

  private onEvent(ev: AgentEvent): void {
    const t = this.tui.theme;
    switch (ev.type) {
      case 'turn-start':
        this.mountSpinner('thinking');
        this.statusBar.update({ busy: true });
        break;

      case 'step-start':
        this.spinner?.view.setLabel('thinking');
        break;

      case 'text-delta':
        this.ensureStream().view.append(ev.text);
        this.tui.invalidate();
        break;

      case 'thinking-delta':
        this.spinner?.view.setLabel('reasoning…');
        this.tui.invalidate();
        break;

      case 'assistant': {
        if (this.stream) {
          const text = this.stream.view.text.trim();
          if (text !== '') {
            this.tui.commit(renderMarkdown(text, this.tui.width, t));
          }
          this.stream.handle.remove();
          this.stream = null;
        }
        break;
      }

      case 'tool-start': {
        const view = new ToolCallView(ev.call);
        const handle = this.tui.addLive(view, { before: this.spinner?.view ?? this.editor });
        this.toolViews.set(ev.call.id, { view, handle });
        break;
      }

      case 'tool-end': {
        const entry = this.toolViews.get(ev.callId);
        if (entry) {
          entry.handle.remove();
          this.toolViews.delete(ev.callId);
          this.tui.commit(toolResultLines(t, entry.view.call, ev.result, this.tui.width, ev.durationMs));
        }
        break;
      }

      case 'permission-request': {
        const view = new PermissionPrompt(ev.request, (decision) => {
          this.engine.respondPermission(ev.request.id, decision);
        });
        const handle = this.tui.addLive(view, { before: this.inputBox, focus: true });
        this.permission = { id: ev.request.id, handle, view };
        break;
      }

      case 'permission-resolved': {
        if (this.permission?.id === ev.id) {
          this.permission.handle.remove();
          this.permission = null;
        }
        break;
      }

      case 'status':
        this.tui.commit([
          ...wrapAnsi((ev.level === 'warn' ? t.warning : t.dim)(`${t.glyphs.bullet} ${ev.message}`), this.tui.width),
        ]);
        break;

      case 'error':
        this.commitError(ev.message);
        break;

      case 'command-result': {
        if (ev.result.kind === 'message') {
          const style = ev.result.level === 'error' ? t.error : ev.result.level === 'warn' ? t.warning : t.dim;
          this.tui.commit(wrapAnsi(style(ev.result.text), this.tui.width));
        } else if (ev.result.kind === 'session-list') {
          this.showSessionPicker(ev.result.sessions);
        }
        break;
      }

      case 'todos': {
        this.todoPanel.setTodos(ev.todos);
        if (this.todoPanel.isEmpty) {
          this.todoHandle?.remove();
          this.todoHandle = null;
        } else if (!this.todoHandle) {
          this.todoHandle = this.tui.addLive(this.todoPanel, { before: this.inputBox });
        }
        this.tui.invalidate();
        break;
      }

      case 'session':
        this.statusBar.update({ model: ev.model });
        this.tui.commit([t.dim(`${t.glyphs.bullet} session ${ev.sessionId}`)]);
        break;

      case 'subagent': {
        // light touch: child tool completions appear as indented dim lines
        const child = ev.event;
        if (child.type === 'tool-end') {
          const mark = child.result.isError ? t.error(t.glyphs.cross) : t.success(t.glyphs.check);
          this.tui.commit([
            `    ${t.dim('↳')} ${mark} ${t.dim(`${child.result.toolName} (${ev.agentId})`)}`,
          ]);
        } else if (child.type === 'text-delta' || child.type === 'step-start') {
          this.spinner?.view.setLabel(`agent ${ev.agentId} working…`);
        }
        break;
      }

      case 'context':
        this.statusBar.update({ contextPct: ev.ratio });
        break;

      case 'compaction': {
        if (ev.phase === 'start') {
          this.mountSpinner('compacting context…');
        } else if (ev.phase === 'end') {
          const detail =
            ev.tokensBefore !== undefined && ev.tokensAfter !== undefined
              ? ` ${Math.round(ev.tokensBefore / 1000)}k → ${Math.round(ev.tokensAfter / 1000)}k tokens`
              : '';
          this.tui.commit([
            t.dim(`${t.glyphs.bullet} ${ev.kind === 'prune' ? 'pruned old tool output' : 'compacted context'}${detail}`),
          ]);
          if (!this.engine.state().turnActive) this.unmountSpinner();
        } else {
          this.tui.commit([t.warning(`${t.glyphs.bullet} compaction failed: ${ev.error ?? 'unknown error'}`)]);
          if (!this.engine.state().turnActive) this.unmountSpinner();
        }
        break;
      }

      case 'mode':
        this.statusBar.update({ mode: ev.mode });
        break;

      case 'model':
        this.statusBar.update({ model: ev.model });
        break;

      case 'turn-end': {
        this.unmountSpinner();
        for (const { handle } of this.toolViews.values()) handle.remove();
        this.toolViews.clear();
        if (this.stream) {
          // stream view without a finalizing assistant event (abort path)
          const text = this.stream.view.text.trim();
          if (text !== '') this.tui.commit(renderMarkdown(text, this.tui.width, t));
          this.stream.handle.remove();
          this.stream = null;
        }
        if (ev.stopReason === 'aborted') {
          this.tui.commit([t.warning(`${t.glyphs.bullet} interrupted`)]);
        }
        this.statusBar.update({ busy: false });
        break;
      }

      default:
        break;
    }
  }

  // ---- helpers ---------------------------------------------------------------

  private ensureStream(): { view: AssistantStreamView; handle: LiveHandle } {
    if (!this.stream) {
      const view = new AssistantStreamView();
      const handle = this.tui.addLive(view, {
        before: firstToolViewOr(this.toolViews, this.spinner?.view ?? this.inputBox),
      });
      this.stream = { view, handle };
    }
    return this.stream;
  }

  private mountSpinner(label: string): void {
    if (this.spinner) {
      this.spinner.view.setLabel(label);
      return;
    }
    const view = new Spinner(label);
    const handle = this.tui.addLive(view, { before: this.inputBox });
    this.spinner = { view, handle };
  }

  private showSessionPicker(sessions: SessionSummary[]): void {
    let handle: LiveHandle | null = null;
    const close = (): void => {
      handle?.remove();
      handle = null;
    };
    const picker = new SelectList<string>({
      title: `sessions (${sessions.length}) — enter resumes, esc closes`,
      maxVisible: 10,
      items: sessions.map((s) => ({
        label: (s.title ?? s.preview ?? '(empty session)').slice(0, 60),
        detail: `${s.modifiedAt.slice(0, 16).replace('T', ' ')} ${s.id.slice(-6)}`,
        value: s.id,
      })),
      onAccept: (item) => {
        close();
        this.engine.handleInput(`/resume ${item.value}`).catch((err) => {
          this.commitError(err instanceof Error ? err.message : String(err));
        });
      },
      onCancel: close,
    });
    handle = this.tui.addLive(picker, { before: this.inputBox, focus: true });
  }

  private unmountSpinner(): void {
    this.spinner?.handle.remove();
    this.spinner = null;
  }

  private commitError(message: string): void {
    const t = this.tui.theme;
    this.tui.commit(wrapAnsi(t.error(`${t.glyphs.cross} ${message}`), this.tui.width));
  }
}

function firstToolViewOr(
  toolViews: Map<string, { view: ToolCallView; handle: LiveHandle }>,
  fallback: Parameters<TUI['addLive']>[0],
): Parameters<TUI['addLive']>[0] {
  const first = toolViews.values().next();
  return first.done ? fallback : first.value.view;
}
