import type { Message, TodoItem, Usage } from '../engine/messages.js';
import type { PermissionMode } from '../engine/events.js';
import type { CompactEntry, MetaEntry, MsgEntry, SessionEntry } from './entries.js';

export interface RebuiltSession {
  meta?: MetaEntry;
  /** Live context: what gets sent to the model (post-compaction-boundary). */
  messages: Message[];
  /** Persisted entry id per live message (parallel to `messages`). */
  msgIds: string[];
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
  /** Count of msg entries seen when the last compact entry appeared. */
  let compactAtMsgCount = 0;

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
        compactAtMsgCount = msgEntries.length;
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

  // Live context: without compaction it's everything; with compaction it's
  // [summary, ...kept verbatim, ...messages persisted after the compact entry].
  let liveEntries: MsgEntry[];
  if (lastCompact) {
    const byId = new Map(msgEntries.map((e) => [e.id, e]));
    const summary = byId.get(lastCompact.summaryMsgId);
    const kept = lastCompact.keep
      .map((id) => byId.get(id))
      .filter((e): e is MsgEntry => e !== undefined);
    const after = msgEntries.slice(compactAtMsgCount);
    liveEntries = summary ? [summary, ...kept, ...after] : [...kept, ...after];
  } else {
    liveEntries = msgEntries;
  }

  const repaired = repairDanglingToolCalls(liveEntries.map((e) => ({ id: e.id, m: e.m })));

  let lastUsage: Usage | undefined;
  for (let i = allMessages.length - 1; i >= 0; i--) {
    const m = allMessages[i] as Message;
    if (m.role === 'assistant' && m.usage) {
      lastUsage = m.usage;
      break;
    }
  }

  return {
    meta,
    messages: repaired.map((r) => r.m),
    msgIds: repaired.map((r) => r.id),
    allMessages,
    todos,
    mode,
    model,
    title,
    nextMsgSeq,
    lastUsage,
    lastCompact,
  };
}

/**
 * A crash between an assistant tool call and its results would leave the wire
 * conversation invalid; synthesize interrupted results for any dangling calls.
 */
function repairDanglingToolCalls(items: Array<{ id: string; m: Message }>): Array<{ id: string; m: Message }> {
  const out: Array<{ id: string; m: Message }> = [];
  let synth = 0;
  for (let i = 0; i < items.length; i++) {
    const item = items[i] as { id: string; m: Message };
    out.push(item);
    const m = item.m;
    if (m.role !== 'assistant' || !m.toolCalls?.length) continue;

    const answered = new Set<string>();
    for (let j = i + 1; j < items.length; j++) {
      const next = (items[j] as { id: string; m: Message }).m;
      if (next.role !== 'toolResult') break;
      answered.add(next.toolCallId);
    }
    for (const call of m.toolCalls) {
      if (!answered.has(call.id)) {
        out.push({
          id: `synth${synth++}`,
          m: {
            role: 'toolResult',
            toolCallId: call.id,
            toolName: call.name,
            content: '[interrupted — no result recorded]',
            isError: true,
          },
        });
      }
    }
  }
  return out;
}
