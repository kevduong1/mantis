import fs from 'node:fs/promises';
import path from 'node:path';
import { mantisHome } from '../session/paths.js';
import { atomicWrite } from '../util/fsx.js';

/**
 * Saved API keys live in ~/.mantis/auth.json — a flat { provider: key } map
 * written by /models. Keys saved here win over config apiKey and env vars
 * (see loadConfig), so pasting a new key always takes effect.
 */
export function authPath(): string {
  return path.join(mantisHome(), 'auth.json');
}

/** Returns {} when the file is missing or unreadable. */
export async function readAuth(): Promise<Record<string, string>> {
  try {
    const value: unknown = JSON.parse(await fs.readFile(authPath(), 'utf8'));
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return {};
    const out: Record<string, string> = {};
    for (const [provider, key] of Object.entries(value)) {
      if (typeof key === 'string' && key !== '') out[provider] = key;
    }
    return out;
  } catch {
    return {};
  }
}

/** Save (or overwrite) a provider's key. Pass null to delete it. */
export async function setAuthKey(
  provider: string,
  key: string | null,
): Promise<{ file: string; replaced: boolean }> {
  const file = authPath();
  const auth = await readAuth();
  const replaced = provider in auth;
  if (key === null) delete auth[provider];
  else auth[provider] = key;
  await atomicWrite(file, `${JSON.stringify(auth, null, 2)}\n`);
  await fs.chmod(file, 0o600).catch(() => {}); // best-effort on non-POSIX
  return { file, replaced };
}
