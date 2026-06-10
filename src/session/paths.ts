import os from 'node:os';
import path from 'node:path';
import { shortId } from '../util/ids.js';

/** Root data dir. MANTIS_HOME overrides for tests and sandboxing. */
export function mantisHome(): string {
  return process.env.MANTIS_HOME || path.join(os.homedir(), '.mantis');
}

/** "/Users/kevin/repos/mantis" → "-Users-kevin-repos-mantis" */
export function sanitizeCwd(cwd: string): string {
  return path.resolve(cwd).replace(/[^a-zA-Z0-9]/g, '-');
}

export function projectDir(cwd: string): string {
  return path.join(mantisHome(), 'projects', sanitizeCwd(cwd));
}

export function sessionsDir(cwd: string): string {
  return path.join(projectDir(cwd), 'sessions');
}

export function sessionPath(cwd: string, sessionId: string): string {
  return path.join(sessionsDir(cwd), `${sessionId}.jsonl`);
}

export function artifactsDir(cwd: string, sessionId: string): string {
  return path.join(projectDir(cwd), 'artifacts', sessionId);
}

export function plansDir(cwd: string): string {
  return path.join(projectDir(cwd), 'plans');
}

export function planPath(cwd: string, sessionId: string): string {
  return path.join(plansDir(cwd), `${sessionId}.md`);
}

export function globalConfigPath(): string {
  return path.join(mantisHome(), 'config.json');
}

export function projectSettingsPath(cwd: string): string {
  return path.join(path.resolve(cwd), '.mantis', 'settings.json');
}

export function historyPath(): string {
  return path.join(mantisHome(), 'history.jsonl');
}

export function logPath(): string {
  return path.join(mantisHome(), 'logs', 'engine.log');
}

export function commandsDirs(cwd: string): string[] {
  return [path.join(mantisHome(), 'commands'), path.join(path.resolve(cwd), '.mantis', 'commands')];
}

export function agentsDirs(cwd: string): string[] {
  return [path.join(mantisHome(), 'agents'), path.join(path.resolve(cwd), '.mantis', 'agents')];
}

/** e.g. "2026-06-10T14-30-22-k3v9qz" — filesystem-safe, sorts chronologically. */
export function newSessionId(now = new Date()): string {
  const iso = now.toISOString().slice(0, 19).replace(/:/g, '-');
  return `${iso}-${shortId(6)}`;
}
