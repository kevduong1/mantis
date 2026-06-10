import fs from 'node:fs/promises';
import { globalConfigPath, projectSettingsPath } from '../session/paths.js';
import { atomicWrite } from '../util/fsx.js';

export type ConfigScope = 'global' | 'project';

/**
 * Sets a dot-path key in the global or project config file. Values are parsed
 * as JSON when possible, else stored as strings.
 */
export async function setConfigValue(
  scope: ConfigScope,
  cwd: string,
  keyPath: string,
  rawValue: string,
): Promise<string> {
  const file = scope === 'global' ? globalConfigPath() : projectSettingsPath(cwd);
  let root: Record<string, unknown> = {};
  try {
    root = JSON.parse(await fs.readFile(file, 'utf8')) as Record<string, unknown>;
  } catch {
    // missing or invalid → start fresh
  }

  let value: unknown = rawValue;
  try {
    value = JSON.parse(rawValue);
  } catch {
    // keep as string
  }

  const keys = keyPath.split('.');
  let node = root;
  for (let i = 0; i < keys.length - 1; i++) {
    const k = keys[i] as string;
    const next = node[k];
    if (typeof next !== 'object' || next === null || Array.isArray(next)) {
      node[k] = {};
    }
    node = node[k] as Record<string, unknown>;
  }
  node[keys[keys.length - 1] as string] = value;

  await atomicWrite(file, `${JSON.stringify(root, null, 2)}\n`);
  return file;
}
