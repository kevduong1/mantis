import type { ToolCall } from '../engine/messages.js';

/**
 * Permission rules: `bash(npm test*)`, `write(src/**)`, or a bare tool name.
 * Bash patterns match the command string; file-tool patterns match the path.
 */
export interface PermissionRule {
  tool: string;
  pattern?: string;
  raw: string;
}

export function parseRule(raw: string): PermissionRule | null {
  const m = /^([a-z_][a-z0-9_]*)(?:\((.*)\))?$/i.exec(raw.trim());
  if (!m) return null;
  return { tool: (m[1] as string).toLowerCase(), pattern: m[2] || undefined, raw: raw.trim() };
}

export function parseRules(raws: string[]): PermissionRule[] {
  const out: PermissionRule[] = [];
  for (const raw of raws) {
    const rule = parseRule(raw);
    if (rule) out.push(rule);
  }
  return out;
}

/** The argument a rule pattern matches against for a given tool call. */
export function ruleArgument(call: ToolCall): string {
  switch (call.name) {
    case 'bash':
      return String(call.args.command ?? '');
    case 'read':
    case 'write':
    case 'edit':
      return String(call.args.path ?? '');
    case 'grep':
    case 'glob':
      return String(call.args.path ?? '.');
    default:
      return '';
  }
}

export function ruleMatches(rule: PermissionRule, call: ToolCall): boolean {
  if (rule.tool !== call.name) return false;
  if (!rule.pattern) return true;
  return wildcardMatch(rule.pattern, ruleArgument(call));
}

export function matchAny(rules: PermissionRule[], call: ToolCall): PermissionRule | null {
  for (const rule of rules) {
    if (ruleMatches(rule, call)) return rule;
  }
  return null;
}

/**
 * Glob-ish wildcard match: `*` spans within a path segment, `**` spans
 * everything, `?` one char. For bash patterns (spaces, no slashes-as-segments)
 * `*` just spans everything.
 */
export function wildcardMatch(pattern: string, value: string): boolean {
  const isPathPattern = pattern.includes('/') || value.includes('/');
  let re = '';
  let i = 0;
  while (i < pattern.length) {
    const ch = pattern[i] as string;
    if (ch === '*') {
      if (pattern[i + 1] === '*') {
        re += '.*';
        i += 2;
        if (pattern[i] === '/') i++; // `**/` also matches zero dirs
        continue;
      }
      re += isPathPattern ? '[^/]*' : '.*';
      i++;
      continue;
    }
    if (ch === '?') {
      re += '.';
      i++;
      continue;
    }
    re += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    i++;
  }
  return new RegExp(`^${re}$`).test(value);
}
