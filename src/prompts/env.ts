import os from 'node:os';
import { gitSummary } from '../util/git.js';

/** Dynamic environment block. Date at day granularity to keep caches stable. */
export async function buildEnvBlock(cwd: string, modelRef: string): Promise<string> {
  const git = await gitSummary(cwd);
  const lines = [
    'Environment:',
    `- cwd: ${cwd}`,
    `- os: ${process.platform} ${os.arch()}`,
    `- date: ${new Date().toISOString().slice(0, 10)}`,
  ];
  if (git) lines.push(`- git: ${git}`);
  lines.push(`- model: ${modelRef}`);
  return lines.join('\n');
}
