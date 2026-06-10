/**
 * Per-model behavior profiles. Resolution order (later wins):
 *   built-in defaults < name-pattern heuristics < config.models[ref]
 */
export type ToolProfileName = 'auto' | 'minimal' | 'core' | 'full';
export type ToolProfile = ToolProfileName | string[];

export interface ModelProfile {
  contextWindow: number;
  maxOutputTokens: number;
  supportsTools: boolean;
  supportsParallelToolCalls: boolean;
  toolProfile: ToolProfile;
  /** 'native' = wire-level function calling. 'prompted' (future) = XML codec. */
  toolMode: 'native' | 'prompted';
  temperature?: number;
  stopSequences?: string[];
  thinking: 'none' | 'native';
  /** Extra lines appended to the system prompt for this model. */
  promptHints?: string[];
  limits?: {
    readLines?: number;
    toolResultTokens?: number;
    idleTimeoutMs?: number;
  };
  compaction?: {
    warnRatio?: number;
    pruneRatio?: number;
    triggerRatio?: number;
    keepLastMessages?: number;
    /** Model ref to use for summarization (default: the session model). */
    model?: string;
  };
}

export const BASE_PROFILE: ModelProfile = {
  contextWindow: 32_768,
  maxOutputTokens: 4096,
  supportsTools: true,
  supportsParallelToolCalls: false,
  toolProfile: 'auto',
  toolMode: 'native',
  thinking: 'none',
};

interface PatternProfile {
  pattern: RegExp;
  profile: Partial<ModelProfile>;
}

/** Heuristics keyed on the bare model name (after "provider/"). */
const PATTERN_PROFILES: PatternProfile[] = [
  {
    pattern: /^qwen2\.5-coder/i,
    profile: {
      contextWindow: 32_768,
      // greedy-ish sampling measurably reduces malformed tool-call JSON
      temperature: 0.2,
      promptHints: ['Do not narrate before tool calls — call the tool directly.'],
    },
  },
  { pattern: /^qwen3/i, profile: { contextWindow: 40_960, temperature: 0.2 } },
  { pattern: /^qwen/i, profile: { contextWindow: 32_768, temperature: 0.2 } },
  {
    pattern: /^llama3\.[123]/i,
    profile: {
      contextWindow: 131_072,
      promptHints: ['Send exactly one tool call per message, then wait for its result.'],
    },
  },
  {
    pattern: /^deepseek-r1/i,
    profile: {
      thinking: 'native',
      contextWindow: 65_536,
      // deepseek's own recommendation for r1
      temperature: 0.6,
      promptHints: ['Keep thinking brief — act with tools early instead of reasoning at length.'],
    },
  },
  { pattern: /^deepseek/i, profile: { contextWindow: 65_536 } },
  { pattern: /^devstral/i, profile: { contextWindow: 131_072 } },
  { pattern: /^(mistral|ministral|codestral)/i, profile: { contextWindow: 32_768 } },
  {
    pattern: /^gemma/i,
    profile: {
      contextWindow: 8192,
      supportsParallelToolCalls: false,
      promptHints: ['Context is small: read files in small windows (limit≈60) and never re-read unchanged files.'],
    },
  },
  { pattern: /^gpt-oss/i, profile: { contextWindow: 131_072, thinking: 'native' } },
  {
    pattern: /^claude-/i,
    profile: {
      contextWindow: 200_000,
      maxOutputTokens: 8192,
      supportsParallelToolCalls: true,
      toolProfile: 'full',
    },
  },
  {
    pattern: /^(gpt-4|gpt-5|o[134])/i,
    profile: { contextWindow: 128_000, supportsParallelToolCalls: true, toolProfile: 'full' },
  },
];

export function resolveProfile(modelId: string, configOverride?: Partial<ModelProfile>): ModelProfile {
  // For routed ids like "qwen/qwen-2.5-coder-32b" (OpenRouter), match on the last segment too.
  const bare = modelId.includes('/') ? (modelId.split('/').pop() as string) : modelId;
  let profile: ModelProfile = { ...BASE_PROFILE };
  for (const { pattern, profile: patch } of PATTERN_PROFILES) {
    if (pattern.test(bare) || pattern.test(modelId)) {
      profile = { ...profile, ...patch };
      break;
    }
  }
  if (configOverride) {
    profile = {
      ...profile,
      ...configOverride,
      limits: { ...profile.limits, ...configOverride.limits },
      compaction: { ...profile.compaction, ...configOverride.compaction },
    };
  }
  return profile;
}

/** Resolves toolProfile:'auto' to a concrete tier based on the context window. */
export function effectiveToolProfile(profile: ModelProfile): Exclude<ToolProfile, 'auto'> {
  if (profile.toolProfile !== 'auto') return profile.toolProfile;
  if (profile.contextWindow < 16_384) return 'minimal';
  if (profile.contextWindow < 49_152) return 'core';
  return 'full';
}
