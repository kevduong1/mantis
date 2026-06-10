import { GlobberBackend } from './globber.js';
import { RipgrepBackend } from './ripgrep.js';
import type { FileDiscoveryBackend, GlobOptions, GrepOptions, GrepResult } from './types.js';

/** Default backend composition: ripgrep for content, tinyglobby for paths. */
export class DefaultDiscovery implements FileDiscoveryBackend {
  private rg = new RipgrepBackend();
  private globber = new GlobberBackend();

  grep(opts: GrepOptions, signal: AbortSignal): Promise<GrepResult> {
    return this.rg.grep(opts, signal);
  }

  glob(opts: GlobOptions, signal: AbortSignal): Promise<{ paths: string[]; clipped: boolean }> {
    return this.globber.glob(opts, signal);
  }
}

export type { FileDiscoveryBackend, GlobOptions, GrepOptions, GrepResult } from './types.js';
