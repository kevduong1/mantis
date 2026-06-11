import { resolveApiKey } from '../config/load.js';
import type { MantisConfig } from '../config/schema.js';
import { AnthropicAdapter } from './anthropic.js';
import { OpenAICompatAdapter } from './openai-compat.js';
import { effectiveToolProfile, resolveProfile, type ModelProfile } from './profiles.js';
import { PromptedCodecAdapter } from './prompted-codec.js';
import type { ProviderAdapter } from './types.js';

export interface ResolvedModel {
  /** Canonical "provider/model" reference. */
  ref: string;
  providerId: string;
  modelId: string;
  adapter: ProviderAdapter;
  profile: ModelProfile;
}

export interface AdapterFactory {
  (providerId: string, config: MantisConfig): ProviderAdapter | null;
}

export class ProviderRegistry {
  private adapters = new Map<string, ProviderAdapter>();
  private promptedAdapters = new Map<string, ProviderAdapter>();

  constructor(
    private config: MantisConfig,
    /** Test seam: inject fake adapters keyed by provider id. */
    private factory?: AdapterFactory,
  ) {}

  resolve(modelRef: string): ResolvedModel {
    const { providerId, modelId } = parseModelRef(modelRef, this.config);
    const ref = `${providerId}/${modelId}`;
    const override = this.config.models[ref] ?? this.config.models[modelId];
    const profile = resolveProfile(modelId, override);
    let adapter = this.getAdapter(providerId);
    if (profile.toolMode === 'prompted') {
      let wrapped = this.promptedAdapters.get(providerId);
      if (!wrapped) {
        wrapped = new PromptedCodecAdapter(adapter);
        this.promptedAdapters.set(providerId, wrapped);
      }
      adapter = wrapped;
    }
    return { ref, providerId, modelId, adapter, profile };
  }

  /** Drop cached adapters so the next resolve picks up new credentials. */
  invalidate(providerId: string): void {
    this.adapters.delete(providerId);
    this.promptedAdapters.delete(providerId);
  }

  getAdapter(providerId: string): ProviderAdapter {
    const cached = this.adapters.get(providerId);
    if (cached) return cached;

    const injected = this.factory?.(providerId, this.config);
    if (injected) {
      this.adapters.set(providerId, injected);
      return injected;
    }

    const entry = this.config.providers[providerId];
    if (!entry) {
      const known = Object.keys(this.config.providers).join(', ');
      throw new Error(`unknown provider "${providerId}" (configured: ${known})`);
    }
    let adapter: ProviderAdapter;
    switch (entry.type) {
      case 'openai-compat': {
        if (!entry.baseUrl) throw new Error(`provider "${providerId}" needs a baseUrl`);
        adapter = new OpenAICompatAdapter({
          id: providerId,
          baseUrl: entry.baseUrl,
          apiKey: resolveApiKey(entry),
          quirks: entry.quirks,
          headers: entry.headers,
        });
        break;
      }
      case 'anthropic':
        adapter = new AnthropicAdapter({
          id: providerId,
          baseUrl: entry.baseUrl,
          apiKey: resolveApiKey(entry),
          headers: entry.headers,
        });
        break;
    }
    this.adapters.set(providerId, adapter);
    return adapter;
  }
}

export function parseModelRef(
  ref: string,
  config: MantisConfig,
): { providerId: string; modelId: string } {
  const slash = ref.indexOf('/');
  if (slash > 0) {
    const providerId = ref.slice(0, slash);
    if (config.providers[providerId]) {
      return { providerId, modelId: ref.slice(slash + 1) };
    }
  }
  // Bare model name — guess the provider.
  if (/^claude-/i.test(ref)) return { providerId: 'anthropic', modelId: ref };
  if (/^(gpt-|o[134])/i.test(ref)) return { providerId: 'openai', modelId: ref };
  if (config.providers.ollama) return { providerId: 'ollama', modelId: ref };
  const first = Object.entries(config.providers).find(([, e]) => e.type === 'openai-compat');
  if (first) return { providerId: first[0], modelId: ref };
  throw new Error(`cannot resolve model "${ref}" — use "provider/model" (e.g. ollama/qwen2.5-coder:14b)`);
}

export { effectiveToolProfile };
