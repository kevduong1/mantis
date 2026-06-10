/** Public headless API. The TUI is one consumer; benchmarks are another. */
export { createEngine, Engine, type EngineOptions, type EngineState } from './engine/engine.js';
export {
  EventBus,
  type AgentEvent,
  type CommandResult,
  type PermissionDecision,
  type PermissionMode,
  type PermissionOption,
  type PermissionRequest,
  type SessionSummary,
} from './engine/events.js';
export type {
  AssistantMessage,
  Message,
  StopReason,
  TodoItem,
  ToolCall,
  ToolResultMessage,
  Usage,
  UserMessage,
} from './engine/messages.js';
export type { ModelProfile } from './providers/profiles.js';
export type {
  ChatRequest,
  ProviderAdapter,
  ProviderEvent,
  WireTool,
} from './providers/types.js';
export type { MantisConfig } from './config/schema.js';
export type { ToolDef, ToolContext, ToolOutput } from './tools/types.js';
export { bootstrapNetwork } from './util/net-bootstrap.js';
