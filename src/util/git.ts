import { execFile } from 'node:child_process';

function run(cwd: string, args: string[]): Promise<string | null> {
  return new Promise((resolve) => {
    const child = execFile('git', args, { cwd, timeout: 5000 }, (err, stdout) => {
      resolve(err ? null : stdout.trim());
    });
    child.on('error', () => resolve(null));
  });
}

/** Current HEAD commit hash, or null when not a repo / no git. */
export function gitHead(cwd: string): Promise<string | null> {
  return run(cwd, ['rev-parse', 'HEAD']);
}

/** One-line git summary for the system prompt, or null when not a repo / no git. */
export async function gitSummary(cwd: string): Promise<string | null> {
  const branch = await run(cwd, ['rev-parse', '--abbrev-ref', 'HEAD']);
  if (branch === null) return null;
  const status = await run(cwd, ['status', '--porcelain']);
  const dirty = status ? status.split('\n').filter(Boolean).length : 0;
  return dirty > 0 ? `branch ${branch}, ${dirty} changed file${dirty === 1 ? '' : 's'}` : `branch ${branch}, clean`;
}
