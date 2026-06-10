import type { CommandResult } from '../engine/events.js';
import { parseCommand } from './parse.js';
import type { Command, CommandApi } from './types.js';

export class CommandRegistry {
  private byName = new Map<string, Command>();
  private commandList: Command[] = [];

  register(cmd: Command): void {
    this.commandList.push(cmd);
    this.byName.set(cmd.name, cmd);
    for (const alias of cmd.aliases ?? []) this.byName.set(alias, cmd);
  }

  list(): Array<{ name: string; description: string }> {
    return this.commandList.map((c) => ({ name: c.name, description: c.description }));
  }

  get(name: string): Command | undefined {
    return this.byName.get(name);
  }

  /** Returns null when input is not a /command at all. */
  async execute(input: string, api: CommandApi): Promise<CommandResult | null> {
    const parsed = parseCommand(input);
    if (!parsed) return null;

    const cmd = this.byName.get(parsed.name);
    if (!cmd) {
      const suggestion = this.closest(parsed.name);
      return {
        kind: 'message',
        level: 'warn',
        text: `unknown command /${parsed.name}${suggestion ? ` — did you mean /${suggestion}?` : ''} (/help lists commands)`,
      };
    }
    try {
      return await cmd.run(api, parsed.args);
    } catch (err) {
      return {
        kind: 'message',
        level: 'error',
        text: `/${parsed.name} failed: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }

  private closest(name: string): string | null {
    let best: string | null = null;
    let bestDist = 3;
    for (const candidate of this.byName.keys()) {
      const d = levenshtein(name, candidate);
      if (d < bestDist) {
        bestDist = d;
        best = candidate;
      }
    }
    return best;
  }
}

function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  const dp = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = dp[0] as number;
    dp[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = dp[j] as number;
      dp[j] = Math.min((dp[j] as number) + 1, (dp[j - 1] as number) + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = tmp;
    }
  }
  return dp[b.length] as number;
}
