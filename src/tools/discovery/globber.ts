import fs from 'node:fs/promises';
import path from 'node:path';
import { glob } from 'tinyglobby';
import type { GlobOptions } from './types.js';

const DEFAULT_IGNORES = [
  '**/node_modules/**',
  '**/.git/**',
  '**/dist/**',
  '**/build/**',
  '**/.next/**',
  '**/coverage/**',
  '**/__pycache__/**',
  '**/.venv/**',
];

export class GlobberBackend {
  async glob(opts: GlobOptions, _signal: AbortSignal): Promise<{ paths: string[]; clipped: boolean }> {
    const matches = await glob(opts.pattern, {
      cwd: opts.path,
      ignore: DEFAULT_IGNORES,
      onlyFiles: true,
      dot: false,
    });

    // newest-first: agents usually want recently touched files
    const withTimes = await Promise.all(
      matches.map(async (rel) => {
        try {
          const st = await fs.stat(path.join(opts.path, rel));
          return { rel, mtime: st.mtimeMs };
        } catch {
          return { rel, mtime: 0 };
        }
      }),
    );
    withTimes.sort((a, b) => b.mtime - a.mtime);

    const clipped = withTimes.length > opts.maxResults;
    return { paths: withTimes.slice(0, opts.maxResults).map((m) => m.rel), clipped };
  }
}
