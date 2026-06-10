import { FuzzyIndex } from './fuzzy.js';
import { GlobberBackend } from './globber.js';
import { RipgrepBackend } from './ripgrep.js';
import type { FileDiscoveryBackend, GlobOptions, GrepOptions, GrepResult } from './types.js';

/** Default backend composition: ripgrep for content, tinyglobby for paths. */
export class DefaultDiscovery implements FileDiscoveryBackend {
  private rg = new RipgrepBackend();
  private globber = new GlobberBackend();
  private fuzzyIndex: FuzzyIndex | null;

  /** Without a root dir, fuzzy lookup is disabled (returns []). */
  constructor(cwd?: string) {
    this.fuzzyIndex = cwd ? new FuzzyIndex(cwd) : null;
  }

  grep(opts: GrepOptions, signal: AbortSignal): Promise<GrepResult> {
    return this.rg.grep(opts, signal);
  }

  glob(opts: GlobOptions, signal: AbortSignal): Promise<{ paths: string[]; clipped: boolean }> {
    return this.globber.glob(opts, signal);
  }

  fuzzy(query: string, signal: AbortSignal): Promise<string[]> {
    return this.fuzzyIndex ? this.fuzzyIndex.suggest(query, signal) : Promise.resolve([]);
  }
}

export type { FileDiscoveryBackend, GlobOptions, GrepOptions, GrepResult } from './types.js';
