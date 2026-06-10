import type { SessionStore } from '../session/store.js';
import type { PermissionMode } from './events.js';
import type { Message, TodoItem } from './messages.js';

/**
 * One conversation context (main session or subagent): live messages plus the
 * persistence hooks that keep the JSONL transcript in sync.
 */
export class AgentState {
  messages: Message[] = [];
  todos: TodoItem[] = [];
  title?: string;
  private msgSeq = 1;

  constructor(
    readonly sessionId: string,
    readonly store: SessionStore | null,
    public mode: PermissionMode,
    public modelRef: string,
  ) {}

  /** Seeds state from a resumed session. */
  hydrate(opts: { messages: Message[]; todos: TodoItem[]; nextMsgSeq: number; title?: string }): void {
    this.messages = opts.messages;
    this.todos = opts.todos;
    this.msgSeq = opts.nextMsgSeq;
    this.title = opts.title;
  }

  async appendMessage(m: Message): Promise<string> {
    const id = `m${this.msgSeq++}`;
    this.messages.push(m);
    await this.store?.append({ t: 'msg', id, ts: Date.now(), m });
    return id;
  }

  async setTodos(todos: TodoItem[]): Promise<void> {
    this.todos = todos;
    await this.store?.append({ t: 'todos', ts: Date.now(), todos });
  }

  async setMode(mode: PermissionMode): Promise<void> {
    this.mode = mode;
    await this.store?.append({ t: 'mode', ts: Date.now(), mode });
  }

  async setModel(modelRef: string): Promise<void> {
    this.modelRef = modelRef;
    await this.store?.append({ t: 'model', ts: Date.now(), model: modelRef });
  }

  async setTitle(title: string): Promise<void> {
    this.title = title;
    await this.store?.append({ t: 'title', ts: Date.now(), title });
  }
}
