import fs from 'node:fs/promises';
import path from 'node:path';
import { shortId } from '../util/ids.js';
import { ensureDir } from '../util/fsx.js';
import { artifactsDir } from './paths.js';

/**
 * Persists oversized tool output to disk so the transcript stays bounded.
 * The truncated tool result references this path; the model can read it with
 * offset/limit if it needs more.
 */
export async function saveArtifact(
  cwd: string,
  sessionId: string,
  prefix: string,
  content: string,
): Promise<string> {
  const dir = artifactsDir(cwd, sessionId);
  await ensureDir(dir);
  const safePrefix = prefix.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 32) || 'output';
  const file = path.join(dir, `${safePrefix}-${shortId(4)}.txt`);
  await fs.writeFile(file, content, 'utf8');
  return file;
}
