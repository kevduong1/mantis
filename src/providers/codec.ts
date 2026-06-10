import type { ToolCall } from '../engine/messages.js';
import type { ChatRequest } from './types.js';

/**
 * Tool-call codec seam for models WITHOUT native function calling.
 *
 * The native codec (default) is a pass-through: tools ride the wire as
 * function definitions and the server parses calls.
 *
 * A future PromptedXmlCodec (profile.toolMode === 'prompted') will:
 *   - prepareRequest: drop wire tools, inject terse tool docs into the system
 *     prompt, and add a stop sequence on the closing tag
 *   - parseResponse: extract <tool_call>{"name":…,"args":…}</tool_call>
 *     blocks from the assistant text via the same JSON repair ladder
 *
 * The loop only ever talks to this interface, so adding the prompted codec
 * touches nothing else.
 */
export interface ToolCallCodec {
  prepareRequest(req: ChatRequest): ChatRequest;
  /** Split prompted tool calls out of the final assistant text. */
  parseResponse(text: string): { text: string; toolCalls: ToolCall[] };
}

export const nativeCodec: ToolCallCodec = {
  prepareRequest: (req) => req,
  parseResponse: (text) => ({ text, toolCalls: [] }),
};
