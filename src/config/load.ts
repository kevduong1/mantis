import fs from 'node:fs/promises';
import path from 'node:path';
import { globalConfigPath, mantisHome, projectSettingsPath } from '../session/paths.js';
import { atomicWrite, ensureDir, fileExists } from '../util/fsx.js';
import { readAuth } from './auth.js';
import { ConfigSchema, DEFAULT_PROVIDERS, defaultConfig, type MantisConfig } from './schema.js';

export interface LoadConfigOptions {
  cwd: string;
  /** Highest-priority programmatic overrides (CLI flags, createEngine opts). */
  overrides?: DeepPartial<MantisConfig>;
}

export type DeepPartial<T> = {
  [K in keyof T]?: T[K] extends Record<string, unknown> ? DeepPartial<T[K]> : T[K];
};

export interface LoadedConfig {
  config: MantisConfig;
  globalPath: string;
  projectPath: string;
  warnings: string[];
}

/**
 * Merge order (later wins): builtin defaults < ~/.mantis/config.json
 * < <project>/.mantis/settings.json < env vars < overrides.
 */
export async function loadConfig(opts: LoadConfigOptions): Promise<LoadedConfig> {
  const warnings: string[] = [];
  const globalPath = globalConfigPath();
  const projectPath = projectSettingsPath(opts.cwd);

  await bootstrapGlobalConfig(globalPath);

  let merged: Record<string, unknown> = structuredClone(defaultConfig()) as unknown as Record<string, unknown>;
  for (const [label, file] of [
    ['global config', globalPath],
    ['project settings', projectPath],
  ] as const) {
    const layer = await readJsonFile(file);
    if (layer === 'invalid') warnings.push(`ignoring ${label} (${file}): invalid JSON`);
    else if (layer) merged = deepMerge(merged, layer);
  }

  const envLayer: Record<string, unknown> = {};
  if (process.env.MANTIS_MODEL) envLayer.defaultModel = process.env.MANTIS_MODEL;
  if (process.env.MANTIS_PERMISSION_MODE) {
    envLayer.permissions = { mode: process.env.MANTIS_PERMISSION_MODE };
  }
  merged = deepMerge(merged, envLayer);
  if (opts.overrides) merged = deepMerge(merged, opts.overrides as Record<string, unknown>);

  const parsed = ConfigSchema.safeParse(merged);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    warnings.push(`config validation failed (${issues}); using defaults where invalid`);
    // Fall back: validate field by field by re-parsing defaults merged with nothing.
    return { config: defaultConfig(), globalPath, projectPath, warnings };
  }

  // Ensure built-in providers exist unless the user overrode them.
  const config = parsed.data;
  config.providers = { ...DEFAULT_PROVIDERS, ...config.providers };

  // Keys saved via /models (~/.mantis/auth.json) win over config apiKey/env.
  const auth = await readAuth();
  for (const [providerId, key] of Object.entries(auth)) {
    const entry = config.providers[providerId];
    if (entry) entry.apiKey = key;
  }
  return { config, globalPath, projectPath, warnings };
}

async function bootstrapGlobalConfig(globalPath: string): Promise<void> {
  if (await fileExists(globalPath)) return;
  await ensureDir(mantisHome());
  await ensureDir(path.dirname(globalPath));
  const seed = {
    defaultModel: defaultConfig().defaultModel,
    providers: DEFAULT_PROVIDERS,
  };
  await atomicWrite(globalPath, `${JSON.stringify(seed, null, 2)}\n`);
}

async function readJsonFile(file: string): Promise<Record<string, unknown> | null | 'invalid'> {
  try {
    const text = await fs.readFile(file, 'utf8');
    const value: unknown = JSON.parse(text);
    return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : 'invalid';
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'ENOENT' ? null : 'invalid';
  }
}

export function deepMerge(
  base: Record<string, unknown>,
  patch: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue;
    const existing = out[key];
    if (isPlainObject(existing) && isPlainObject(value)) {
      out[key] = deepMerge(existing, value);
    } else {
      out[key] = value;
    }
  }
  return out;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** Resolve the API key for a provider entry: explicit key, then env var. */
export function resolveApiKey(entry: { apiKey?: string; apiKeyEnv?: string }): string | undefined {
  if (entry.apiKey) return entry.apiKey;
  if (entry.apiKeyEnv) return process.env[entry.apiKeyEnv] || undefined;
  return undefined;
}
