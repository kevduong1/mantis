/**
 * Post-edit verification: config-declared check commands (`checks` in
 * .mantis/settings.json) run when the model tries to finish a turn that
 * mutated files. Failures are fed back as a synthetic message so the model
 * self-corrects instead of declaring victory on broken code.
 */
import { spawn } from 'node:child_process';
import type { CheckEntry } from '../config/schema.js';
import { headTailTruncate } from '../tools/truncate.js';
import { log } from '../util/log.js';

const DEFAULT_TIMEOUT_MS = 120_000;
/** Grace between SIGTERM and SIGKILL for processes that ignore the former. */
const KILL_GRACE_MS = 5_000;
const OUTPUT_TOKEN_CAP = 1500;

export interface CheckResult {
  cmd: string;
  ok: boolean;
  output: string;
}

export type RunChecks = (signal: AbortSignal) => Promise<CheckResult[]>;

export async function runChecks(cwd: string, entries: CheckEntry[], signal: AbortSignal): Promise<CheckResult[]> {
  const results: CheckResult[] = [];
  for (const entry of entries) {
    if (signal.aborted) break;
    const { cmd, timeoutMs } = typeof entry === 'string' ? { cmd: entry, timeoutMs: undefined } : entry;
    const started = Date.now();
    const result = await runOne(cwd, cmd, timeoutMs ?? DEFAULT_TIMEOUT_MS, signal);
    log(result.ok ? 'info' : 'warn', 'post-edit check', { cmd, ok: result.ok, durationMs: Date.now() - started });
    results.push(result);
  }
  return results;
}

function runOne(cwd: string, cmd: string, timeoutMs: number, signal: AbortSignal): Promise<CheckResult> {
  return new Promise((resolve) => {
    // detached → own process group, so killing reaches grandchildren
    // (e.g. "npm test" → vitest workers) instead of just the shell.
    const child = spawn('/bin/bash', ['-c', cmd], { cwd, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
    let output = '';
    let settled = false;
    let killTimer: NodeJS.Timeout | null = null;

    const kill = (sig: NodeJS.Signals): void => {
      if (child.pid === undefined) return;
      try {
        process.kill(-child.pid, sig);
      } catch {
        child.kill(sig); // group already gone (or spawn failed) — try the child directly
      }
    };
    const terminate = (): void => {
      kill('SIGTERM');
      killTimer = setTimeout(() => kill('SIGKILL'), KILL_GRACE_MS);
      killTimer.unref?.();
    };
    const finish = (ok: boolean, extra = ''): void => {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', onAbort);
      clearTimeout(timer);
      const truncated = headTailTruncate(output + extra, OUTPUT_TOKEN_CAP);
      resolve({ cmd, ok, output: truncated.text });
    };
    const onAbort = (): void => {
      terminate();
      finish(false, '\n[check aborted]');
    };
    const timer = setTimeout(() => {
      terminate();
      finish(false, `\n[check timed out after ${timeoutMs / 1000}s]`);
    }, timeoutMs);
    signal.addEventListener('abort', onAbort, { once: true });

    child.stdout.on('data', (chunk: Buffer) => (output += chunk.toString()));
    child.stderr.on('data', (chunk: Buffer) => (output += chunk.toString()));
    child.on('error', (err) => finish(false, `\n${String(err)}`));
    child.on('close', (code) => {
      if (killTimer) clearTimeout(killTimer);
      finish(code === 0);
    });
  });
}
