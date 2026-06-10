import { spawn } from 'node:child_process';
import path from 'node:path';
import { z } from 'zod';
import { headTailTruncate } from './truncate.js';
import type { ToolDef, ToolOutput } from './types.js';

const DEFAULT_TIMEOUT_MS = 120_000;
const MAX_TIMEOUT_MS = 600_000;
/** Hard in-memory cap; beyond this we keep head + a rolling tail. */
const MAX_CAPTURE_BYTES = 2 * 1024 * 1024;

const schema = z.object({
  command: z.string().describe('shell command'),
  timeout_ms: z.coerce
    .number()
    .int()
    .min(1000)
    .max(MAX_TIMEOUT_MS)
    .optional()
    .describe(`timeout in ms (default ${DEFAULT_TIMEOUT_MS})`),
  cwd: z.string().optional().describe('working directory'),
});

export const bashTool: ToolDef<typeof schema> = {
  name: 'bash',
  description: 'Run a shell command. Returns stdout+stderr.',
  schema,
  readOnly: false,
  async run(ctx, args, signal) {
    const timeoutMs = args.timeout_ms ?? DEFAULT_TIMEOUT_MS;
    const cwd = args.cwd ? path.resolve(ctx.cwd, args.cwd) : ctx.cwd;

    const result = await execCapture(args.command, { cwd, timeoutMs, signal, onOutput: ctx.onOutput });

    let text = result.output.trimEnd();
    const annotations: string[] = [];
    if (result.timedOut) annotations.push(`(killed: timeout after ${Math.round(timeoutMs / 1000)}s)`);
    else if (result.aborted) annotations.push('(interrupted by user)');
    else if (result.exitCode !== 0) annotations.push(`(exit ${result.exitCode})`);
    if (annotations.length > 0) text = text === '' ? annotations.join(' ') : `${text}\n${annotations.join(' ')}`;
    if (text === '') text = '(no output)';

    const truncated = headTailTruncate(text, ctx.limits.maxToolResultTokens);
    const out: ToolOutput = {
      content: truncated.text,
      isError: result.exitCode !== 0 || result.timedOut || result.aborted,
    };
    if (truncated.truncated) {
      const artifactPath = await ctx.saveArtifact('bash', result.output);
      out.content += `\n[full output: ${artifactPath}]`;
      out.meta = { truncated: true, artifactPath };
    }
    return out;
  },
};

interface ExecResult {
  output: string;
  exitCode: number;
  timedOut: boolean;
  aborted: boolean;
}

export function execCapture(
  command: string,
  opts: { cwd: string; timeoutMs: number; signal: AbortSignal; onOutput?: (chunk: string) => void },
): Promise<ExecResult> {
  return new Promise((resolve) => {
    const child = spawn('/bin/bash', ['-c', command], {
      cwd: opts.cwd,
      detached: true, // own process group → we can kill the whole tree
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        ...process.env,
        NO_COLOR: '1',
        CLICOLOR: '0',
        FORCE_COLOR: '0',
        TERM: 'dumb',
        PAGER: 'cat',
        GIT_PAGER: 'cat',
      },
    });

    let head = '';
    let tail = '';
    let totalBytes = 0;
    let timedOut = false;
    let aborted = false;
    let settled = false;

    const append = (chunk: Buffer) => {
      const s = chunk.toString('utf8');
      totalBytes += chunk.length;
      opts.onOutput?.(s);
      if (head.length < MAX_CAPTURE_BYTES / 2) {
        head += s;
      } else {
        tail += s;
        if (tail.length > MAX_CAPTURE_BYTES / 2) {
          tail = tail.slice(tail.length - Math.floor(MAX_CAPTURE_BYTES / 2));
        }
      }
    };

    child.stdout.on('data', append);
    child.stderr.on('data', append);

    const killTree = (sig: NodeJS.Signals) => {
      if (child.pid === undefined) return;
      try {
        process.kill(-child.pid, sig);
      } catch {
        try {
          child.kill(sig);
        } catch {
          // already gone
        }
      }
    };

    const timeout = setTimeout(() => {
      timedOut = true;
      killTree('SIGTERM');
      setTimeout(() => killTree('SIGKILL'), 5000).unref();
    }, opts.timeoutMs);

    const onAbort = () => {
      aborted = true;
      killTree('SIGTERM');
      setTimeout(() => killTree('SIGKILL'), 5000).unref();
    };
    if (opts.signal.aborted) onAbort();
    else opts.signal.addEventListener('abort', onAbort, { once: true });

    const finish = (exitCode: number) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      opts.signal.removeEventListener('abort', onAbort);
      const omitted = totalBytes > head.length + tail.length;
      const output = omitted ? `${head}\n[... output exceeded 2MB buffer ...]\n${tail}` : head + tail;
      resolve({ output, exitCode, timedOut, aborted });
    };

    child.on('error', (err) => {
      head += `spawn error: ${err.message}`;
      finish(127);
    });
    child.on('close', (code) => finish(code ?? 1));
  });
}
