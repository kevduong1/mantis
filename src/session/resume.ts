import type { Message, TodoItem, Usage } from '../engine/messages.js';
import type { PermissionMode } from '../engine/events.js';
import type { CompactEntry, MetaEntry, MsgEntry, SessionEntry } from './entries.js';

export interface RebuiltSession {
  meta?: MetaEntry;
  /** Live context: what gets sent to the model (post-compaction-boundary). */
  messages: Message[];
  /** Full transcript (for history display). */
  allMessages: Message[];
  todos: TodoItem[];
  mode?: PermissionMode;
  model?: string;
  title?: string;
  /** Next message sequence number (ids are "m<seq>"). */
  nextMsgSeq: number;
  lastUsage?: Usage;
  lastCompact?: CompactEntry;
}

/** Replays a session's JSONL entries into live state. */
export function rebuildSession(entries: SessionEntry[]): RebuiltSession {
  let meta: MetaEntry | undefined;
  const msgEntries: MsgEntry[] = [];
  let todos: TodoItem[] = [];
  let mode: PermissionMode | undefined;
  let model: string | undefined;
  let title: string | undefined;
  let lastCompact: CompactEntry | undefined;

  for (const entry of entries) {
    switch (entry.t) {
      case 'meta':
        meta = entry;
        model = model ?? entry.model;
        break;
      case 'msg':
        msgEntries.push(entry);
        break;
      case 'todos':
        todos = entry.todos;
        break;
      case 'mode':
        mode = entry.mode;
        break;
      case 'model':
        model = entry.model;
        break;
      case 'title':
        title = entry.title;
        break;
      case 'compact':
        lastCompact = entry;
        break;
      case 'plan':
        break;
    }
  }

  let nextMsgSeq = 1;
  for (const e of msgEntries) {
    const n = Number(e.id.replace(/^m/, ''));
    if (Number.isFinite(n) && n >= nextMsgSeq) nextMsgSeq = n + 1;
  }

  const allMessages = msgEntries.map((e) => e.m);

  // Live context starts at the compaction summary message (inclusive).
  let liveStart = 0;
  if (lastCompact) {
    const idx = msgEntries.findIndex((e) => e.id === lastCompact.summaryMsgId);
    if (idx !== -1) liveStart = idx;
  }
  const messages = repairDanglingToolCalls(allMessages.slice(liveStart));

  let lastUsage: Usage | undefined;
  for (let i = allMessages.length - 1; i >= 0; i--) {
    const m = allMessages[i] as Message;
    if (m.role === 'assistant' && m.usage) {
      lastUsage = m.usage;
      break;
    }
  }

  return { meta, messages, allMessages, todos, mode, model, title, nextMsgSeq, lastUsage, lastCompact };
}

/**
 * A crash between an assistant tool call and its results would leave the wire
 * conversation invalid; synthesize interrupted results for any dangling calls.
 */
function repairDanglingToolCalls(messages: Message[]): Message[] {
  const out: Message[] = [];
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i] as Message;
    out.push(m);
    if (m.role !== 'assistant' || !m.toolCalls?.length) continue;

    const answered = new Set<string>();
    for (let j = i + 1; j < messages.length; j++) {
      const next = messages[j] as Message;
      if (next.role !== 'toolResult') break;
      answered.add(next.toolCallId);
    }
    for (const call of m.toolCalls) {
      if (!answered.has(call.id)) {
        out.push({
          role: 'toolResult',
          toolCallId: call.id,
          toolName: call.name,
          content: '[interrupted — no result recorded]',
          isError: true,
        });
      }
    }
  }
  return out;
}
