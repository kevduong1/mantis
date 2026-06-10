/**
 * File discovery seam. The default backend is ripgrep + tinyglobby; a future
 * fff backend (Rust fuzzy finder with frecency index) implements the same
 * interface and slots in via config.
 */
export interface GrepOptions {
  pattern: string;
  /** Absolute directory or file to search. */
  path: string;
  glob?: string;
  mode: 'content' | 'files' | 'count';
  contextLines?: number;
  ignoreCase?: boolean;
  /** Hard cap on collected lines (OOM guard, not the display limit). */
  maxLines: number;
}

export interface GrepResult {
  /** Output lines (content: "path:line:text", files: paths, count: "path:n"). */
  lines: string[];
  /** True when collection stopped at maxLines (there were more). */
  clipped: boolean;
}

export interface GlobOptions {
  pattern: string;
  /** Absolute base directory. */
  path: string;
  maxResults: number;
}

export interface FileDiscoveryBackend {
  grep(opts: GrepOptions, signal: AbortSignal): Promise<GrepResult>;
  /** Returns matching paths (relative to opts.path), newest first. */
  glob(opts: GlobOptions, signal: AbortSignal): Promise<{ paths: string[]; clipped: boolean }>;
  /** Optional fuzzy path lookup (fff territory). */
  fuzzy?(query: string, signal: AbortSignal): Promise<string[]>;
}
