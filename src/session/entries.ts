import { z } from 'zod';
import type { Message, TodoItem } from '../engine/messages.js';

/**
 * JSONL transcript entry schemas. Short keys keep transcripts compact.
 * `v` is the format version for future migrations.
 */

const ToolCallSchema = z.object({
  id: z.string(),
  name: z.string(),
  args: z.record(z.string(), z.unknown()),
  rawArgs: z.string(),
  parseError: z.string().optional(),
});

const UsageSchema = z.object({
  promptTokens: z.number().optional(),
  completionTokens: z.number().optional(),
  cacheReadTokens: z.number().optional(),
});

export const MessageSchema: z.ZodType<Message> = z.discriminatedUnion('role', [
  z.object({ role: z.literal('system'), content: z.string() }),
  z.object({
    role: z.literal('user'),
    content: z.string(),
    meta: z
      .object({
        compactSummary: z.boolean().optional(),
        synthetic: z.boolean().optional(),
        orientation: z.boolean().optional(),
        contextPack: z.boolean().optional(),
      })
      .optional(),
  }),
  z.object({
    role: z.literal('assistant'),
    content: z.string(),
    thinking: z.string().optional(),
    toolCalls: z.array(ToolCallSchema).optional(),
    stopReason: z
      .enum(['stop', 'tool_use', 'length', 'stop_sequence', 'aborted', 'refusal', 'error'])
      .optional(),
    usage: UsageSchema.optional(),
    model: z.string().optional(),
  }),
  z.object({
    role: z.literal('toolResult'),
    toolCallId: z.string(),
    toolName: z.string(),
    content: z.string(),
    isError: z.boolean().optional(),
    meta: z
      .object({
        truncated: z.boolean().optional(),
        artifactPath: z.string().optional(),
        durationMs: z.number().optional(),
        pruned: z.boolean().optional(),
      })
      .optional(),
  }),
]) as z.ZodType<Message>;

const TodoSchema = z.object({
  content: z.string(),
  status: z.enum(['pending', 'in_progress', 'completed']),
});

export const MetaEntrySchema = z.object({
  t: z.literal('meta'),
  v: z.number().default(1),
  id: z.string(),
  cwd: z.string(),
  model: z.string(),
  createdAt: z.string(),
  engine: z.string().optional(),
  parent: z.object({ sessionId: z.string(), toolCallId: z.string() }).optional(),
});

export const MsgEntrySchema = z.object({
  t: z.literal('msg'),
  id: z.string(), // m1, m2, ...
  ts: z.number(),
  m: MessageSchema,
});

export const CompactEntrySchema = z.object({
  t: z.literal('compact'),
  ts: z.number(),
  kind: z.enum(['auto', 'manual']),
  summaryMsgId: z.string(),
  /** Ids of pre-compaction messages kept verbatim in the live context. */
  keep: z.array(z.string()).default([]),
  tokensBefore: z.number().optional(),
  tokensAfter: z.number().optional(),
});

export const TodosEntrySchema = z.object({
  t: z.literal('todos'),
  ts: z.number(),
  todos: z.array(TodoSchema),
});

export const ModeEntrySchema = z.object({
  t: z.literal('mode'),
  ts: z.number(),
  mode: z.enum(['plan', 'ask', 'auto', 'yolo']),
});

export const ModelEntrySchema = z.object({
  t: z.literal('model'),
  ts: z.number(),
  model: z.string(),
});

export const TitleEntrySchema = z.object({
  t: z.literal('title'),
  ts: z.number(),
  title: z.string(),
});

export const PlanEntrySchema = z.object({
  t: z.literal('plan'),
  ts: z.number(),
  path: z.string(),
  status: z.enum(['created', 'approved', 'rejected']),
});

export const SessionEntrySchema = z.discriminatedUnion('t', [
  MetaEntrySchema,
  MsgEntrySchema,
  CompactEntrySchema,
  TodosEntrySchema,
  ModeEntrySchema,
  ModelEntrySchema,
  TitleEntrySchema,
  PlanEntrySchema,
]);

export type SessionEntry = z.infer<typeof SessionEntrySchema>;
export type MetaEntry = z.infer<typeof MetaEntrySchema>;
export type MsgEntry = z.infer<typeof MsgEntrySchema>;
export type CompactEntry = z.infer<typeof CompactEntrySchema>;
export type { TodoItem };
