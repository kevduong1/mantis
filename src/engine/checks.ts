/**
 * Post-edit verification: config-declared check commands (`checks` in
 * .mantis/settings.json) run when the model tries to finish a turn that
 * mutated files. Failures are fed back as a synthetic message so the model
 * self-corrects instead of declaring victory on broken code.
 */
import { spawn } from 'node:child_process';
import { headTailTruncate } from '../tools/truncate.js';
import { log } from '../util/log.js';

const CHECK_TIMEOUT_MS = 120_000;
const OUTPUT_TOKEN_CAP = 1500;

export interface CheckResult {
  cmd: string;
  ok: boolean;
  output: string;
}

export type RunChecks = (signal: AbortSignal) => Promise<CheckResult[]>;

export async function runChecks(cwd: string, commands: string[], signal: AbortSignal): Promise<CheckResult[]> {
  const results: CheckResult[] = [];
  for (const cmd of commands) {
    if (signal.aborted) break;
    const started = Date.now();
    const result = await runOne(cwd, cmd, signal);
    log(result.ok ? 'info' : 'warn', 'post-edit check', { cmd, ok: result.ok, durationMs: Date.now() - started });
    results.push(result);
  }
  return results;
}

function runOne(cwd: string, cmd: string, signal: AbortSignal): Promise<CheckResult> {
  return new Promise((resolve) => {
    const child = spawn('/bin/bash', ['-c', cmd], { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    let settled = false;
    const finish = (ok: boolean, extra = ''): void => {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', onAbort);
      clearTimeout(timer);
      const truncated = headTailTruncate(output + extra, OUTPUT_TOKEN_CAP);
      resolve({ cmd, ok, output: truncated.text });
    };
    const onAbort = (): void => {
      child.kill('SIGTERM');
      finish(false, '\n[check aborted]');
    };
    const timer = setTimeout(() => {
      child.kill('SIGTERM');
      finish(false, `\n[check timed out after ${CHECK_TIMEOUT_MS / 1000}s]`);
    }, CHECK_TIMEOUT_MS);
    signal.addEventListener('abort', onAbort, { once: true });

    child.stdout.on('data', (chunk: Buffer) => (output += chunk.toString()));
    child.stderr.on('data', (chunk: Buffer) => (output += chunk.toString()));
    child.on('error', (err) => finish(false, `\n${String(err)}`));
    child.on('close', (code) => finish(code === 0));
  });
}
