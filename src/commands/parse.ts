export interface ParsedCommand {
  name: string;
  args: string;
}

/** "/model ollama/x" → { name: "model", args: "ollama/x" }; null if not a command. */
export function parseCommand(input: string): ParsedCommand | null {
  const m = /^\/([a-zA-Z0-9_-]+)(?:\s+([\s\S]*))?$/.exec(input.trim());
  if (!m) return null;
  return { name: (m[1] as string).toLowerCase(), args: (m[2] ?? '').trim() };
}
