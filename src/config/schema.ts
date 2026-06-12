import { z } from 'zod';

export const ProviderEntrySchema = z.object({
  type: z.enum(['openai-compat', 'anthropic']),
  baseUrl: z.string().optional(),
  apiKey: z.string().optional(),
  /** Name of the env var holding the key (preferred over apiKey in files). */
  apiKeyEnv: z.string().optional(),
  headers: z.record(z.string(), z.string()).optional(),
  quirks: z
    .object({
      noSystemRole: z.boolean().optional(),
      noStreamUsage: z.boolean().optional(),
    })
    .optional(),
});

export const ModelOverrideSchema = z.object({
  contextWindow: z.number().int().positive().optional(),
  maxOutputTokens: z.number().int().positive().optional(),
  supportsTools: z.boolean().optional(),
  supportsParallelToolCalls: z.boolean().optional(),
  toolProfile: z.union([z.enum(['auto', 'minimal', 'core', 'full']), z.array(z.string())]).optional(),
  toolMode: z.enum(['native', 'prompted']).optional(),
  temperature: z.number().optional(),
  stopSequences: z.array(z.string()).optional(),
  thinking: z.enum(['none', 'native']).optional(),
  promptHints: z.array(z.string()).optional(),
  limits: z
    .object({
      readLines: z.number().int().positive().optional(),
      toolResultTokens: z.number().int().positive().optional(),
      idleTimeoutMs: z.number().int().positive().optional(),
    })
    .optional(),
  compaction: z
    .object({
      warnRatio: z.number().min(0).max(1).optional(),
      pruneRatio: z.number().min(0).max(1).optional(),
      triggerRatio: z.number().min(0).max(1).optional(),
      keepLastMessages: z.number().int().positive().optional(),
      model: z.string().optional(),
    })
    .optional(),
});

export const ConfigSchema = z.object({
  defaultModel: z.string().default('ollama/qwen2.5-coder:14b'),
  providers: z.record(z.string(), ProviderEntrySchema).default({}),
  models: z.record(z.string(), ModelOverrideSchema).default({}),
  permissions: z
    .object({
      mode: z.enum(['plan', 'ask', 'auto', 'yolo']).default('ask'),
      allow: z.array(z.string()).default([]),
      deny: z.array(z.string()).default([]),
    })
    .default({ mode: 'ask', allow: [], deny: [] }),
  agents: z
    .object({
      maxConcurrency: z.number().int().min(1).default(2),
      maxDepth: z.number().int().min(0).default(1),
      maxSteps: z.number().int().min(1).default(25),
    })
    .default({ maxConcurrency: 2, maxDepth: 1, maxSteps: 25 }),
  compaction: z
    .object({
      warnRatio: z.number().min(0).max(1).default(0.7),
      pruneRatio: z.number().min(0).max(1).default(0.75),
      triggerRatio: z.number().min(0).max(1).default(0.85),
      keepLastMessages: z.number().int().min(2).default(8),
      model: z.string().optional(),
    })
    .default({ warnRatio: 0.7, pruneRatio: 0.75, triggerRatio: 0.85, keepLastMessages: 8 }),
  /** Commands run when the model finishes a turn that edited files (e.g. "npm run typecheck"). */
  checks: z
    .array(
      z.union([
        z.string(),
        z.object({ cmd: z.string(), timeoutMs: z.number().int().positive().optional() }),
      ]),
    )
    .default([]),
  orientation: z
    .object({
      /** Inject a repo map as a synthetic message on the first turn (and after compaction). */
      autoOrient: z.boolean().default(true),
      /** Override the map's token budget (default ~2% of usable context). */
      mapTokens: z.number().int().positive().optional(),
    })
    .default({ autoOrient: true }),
  maxStepsPerTurn: z.number().int().min(1).default(40),
  /** Generate a session title with the model after the first turn. */
  sessionTitles: z.boolean().default(true),
});

export type MantisConfig = z.infer<typeof ConfigSchema>;
export type ProviderEntry = z.infer<typeof ProviderEntrySchema>;
export type ModelOverride = z.infer<typeof ModelOverrideSchema>;
export type CheckEntry = MantisConfig['checks'][number];

export const DEFAULT_PROVIDERS: Record<string, ProviderEntry> = {
  // 127.0.0.1, not localhost: Node may try ::1 first, and Ollama/LM Studio
  // bind IPv4-only by default.
  ollama: { type: 'openai-compat', baseUrl: 'http://127.0.0.1:11434/v1' },
  lmstudio: { type: 'openai-compat', baseUrl: 'http://127.0.0.1:1234/v1' },
  openrouter: { type: 'openai-compat', baseUrl: 'https://openrouter.ai/api/v1', apiKeyEnv: 'OPENROUTER_API_KEY' },
  openai: { type: 'openai-compat', baseUrl: 'https://api.openai.com/v1', apiKeyEnv: 'OPENAI_API_KEY' },
  anthropic: { type: 'anthropic', apiKeyEnv: 'ANTHROPIC_API_KEY' },
};

export function defaultConfig(): MantisConfig {
  const config = ConfigSchema.parse({});
  config.providers = { ...DEFAULT_PROVIDERS };
  return config;
}
