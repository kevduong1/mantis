import { spawn } from 'node:child_process';
import type { GrepOptions, GrepResult } from './types.js';

const GREP_TIMEOUT_MS = 10_000;

let rgPathPromise: Promise<string> | null = null;

/** Locate ripgrep: system rg first, @vscode/ripgrep fallback. Cached. */
export function findRg(): Promise<string> {
  rgPathPromise ??= (async () => {
    if (await canRun('rg')) return 'rg';
    try {
      const mod = (await import('@vscode/ripgrep')) as { rgPath: string };
      return mod.rgPath;
    } catch {
      throw new Error('ripgrep not found — install rg (brew install ripgrep) or npm i @vscode/ripgrep');
    }
  })();
  return rgPathPromise;
}

function canRun(bin: string): Promise<boolean> {
  return new Promise((resolve) => {
    const child = spawn(bin, ['--version'], { stdio: 'ignore' });
    child.on('error', () => resolve(false));
    child.on('close', (code) => resolve(code === 0));
  });
}

export class RipgrepBackend {
  async grep(opts: GrepOptions, signal: AbortSignal): Promise<GrepResult> {
    const rg = await findRg();
    const args = ['--color=never', '--no-heading'];

    switch (opts.mode) {
      case 'content':
        args.push('--line-number');
        if (opts.contextLines && opts.contextLines > 0) args.push('-C', String(opts.contextLines));
        break;
      case 'files':
        args.push('--files-with-matches');
        break;
      case 'count':
        args.push('--count-matches');
        break;
    }
    if (opts.ignoreCase) args.push('--ignore-case');
    if (opts.glob) args.push('--glob', opts.glob);
    args.push('--', opts.pattern, opts.path);

    return new Promise<GrepResult>((resolve, reject) => {
      const child = spawn(rg, args, { stdio: ['ignore', 'pipe', 'pipe'] });
      const lines: string[] = [];
      let clipped = false;
      let buf = '';
      let stderr = '';
      let settled = false;

      const finish = (fn: () => void): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal.removeEventListener('abort', onAbort);
        fn();
      };

      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        finish(() => reject(new Error(`search timed out after ${GREP_TIMEOUT_MS / 1000}s — narrow the pattern or path`)));
      }, GREP_TIMEOUT_MS);

      const onAbort = (): void => {
        child.kill('SIGKILL');
        finish(() => reject(new Error('aborted')));
      };
      signal.addEventListener('abort', onAbort, { once: true });

      child.stdout.on('data', (chunk: Buffer) => {
        if (clipped) return;
        buf += chunk.toString('utf8');
        let idx: number;
        while ((idx = buf.indexOf('\n')) !== -1) {
          if (lines.length >= opts.maxLines) {
            clipped = true;
            child.kill('SIGKILL');
            buf = '';
            return;
          }
          lines.push(buf.slice(0, idx));
          buf = buf.slice(idx + 1);
        }
      });
      child.stderr.on('data', (chunk: Buffer) => {
        stderr += chunk.toString('utf8');
      });
      child.on('error', (err) => finish(() => reject(err)));
      child.on('close', (code) => {
        finish(() => {
          if (buf.trim() !== '' && lines.length < opts.maxLines) lines.push(buf.trimEnd());
          if (code === 2 && lines.length === 0 && !clipped) {
            reject(new Error(stderr.split('\n')[0] || 'ripgrep failed'));
          } else {
            resolve({ lines, clipped });
          }
        });
      });
    });
  }
}
