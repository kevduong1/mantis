/**
 * Table-driven shell-command safety classification.
 *
 *   safe      → auto-allowed in auto mode and plan mode
 *   unsafe    → asks (auto/ask), blocked in plan mode
 *   dangerous → always asks except yolo, shown loud in the dialog
 */
export type BashSafety = 'safe' | 'unsafe' | 'dangerous';

/** First-word allowlist; value = flags/patterns that revoke safety. */
const SAFE_COMMANDS: Record<string, RegExp[] | null> = {
  ls: null,
  pwd: null,
  echo: null,
  printf: null,
  cat: null,
  head: null,
  tail: null,
  wc: null,
  which: null,
  whereis: null,
  type: null,
  file: null,
  stat: null,
  du: null,
  df: null,
  date: null,
  whoami: null,
  uname: null,
  hostname: null,
  id: null,
  sort: null,
  uniq: null,
  cut: null,
  tr: null,
  column: null,
  diff: null,
  cmp: null,
  realpath: null,
  dirname: null,
  basename: null,
  grep: null,
  rg: null,
  fd: [/(^|\s)(-x|--exec)\b/],
  find: [/(^|\s)-delete\b/, /(^|\s)-exec\b/, /(^|\s)-okdir?\b/],
  tree: null,
  sed: [/(^|\s)-i\b/],
  awk: null,
  jq: null,
  xargs: null, // the command xargs runs is classified by the pipeline scan below
  env: null,
  printenv: null,
  sleep: null,
  true: null,
  false: null,
  test: null,
  wc2: null,
};

/** git subcommands that only read. */
const SAFE_GIT_SUBCOMMANDS = new Set([
  'status',
  'log',
  'diff',
  'show',
  'blame',
  'shortlog',
  'describe',
  'rev-parse',
  'ls-files',
  'ls-remote',
  'branch',
  'tag',
  'stash',
  'remote',
  'config',
  'reflog',
  'cherry',
  'grep',
]);
/** git subcommand arguments that mutate despite a "safe" subcommand. */
const GIT_MUTATING_ARGS = /(^|\s)(-d|-D|--delete|--force|-f|add|pop|drop|apply|set-url|--global|--unset)\b/;

// Scanned anywhere in the command (a dangerous op inside $() or a pipeline is
// still dangerous). False positives just mean an extra ask — acceptable.
const DANGEROUS_PATTERNS: RegExp[] = [
  /\bsudo\b/,
  /\brm\s+(-[a-zA-Z]*[rf][a-zA-Z]*\s*)+/, // rm -r / rm -f variants
  /\bdd\s+if=/,
  /\bmkfs/,
  /\bshutdown\b/,
  /\breboot\b/,
  /\bcurl\b.*\|\s*(ba|z)?sh/,
  /\bwget\b.*\|\s*(ba|z)?sh/,
  /\bgit\s+push\b.*(\s--force|\s-f)\b/,
  /\bgit\s+(reset\s+--hard|clean\b)/,
  /\bkill\s+-9\s+-?1\b/,
  /:\(\)\s*\{.*\}\s*;?\s*:/, // fork bomb
  /\bchmod\b.*-R.*777/,
];

/** Redirections that don't write anywhere real. */
const HARMLESS_REDIRECT = /(\d?>>?\s*(\/dev\/null|&\d))/g;

export function classifyBash(command: string): BashSafety {
  const cmd = command.trim();
  if (cmd === '') return 'safe';

  for (const re of DANGEROUS_PATTERNS) {
    if (re.test(cmd)) return 'dangerous';
  }

  // Command substitution and backticks can hide anything.
  if (cmd.includes('$(') || cmd.includes('`') || cmd.includes('<(')) return 'unsafe';

  // Redirections write files (except /dev/null and fd dups).
  const withoutHarmless = cmd.replace(HARMLESS_REDIRECT, '');
  if (/[^<>]>|^>/.test(withoutHarmless.replace(/\d>&\d/g, ''))) {
    if (withoutHarmless.includes('>')) return 'unsafe';
  }

  // Every pipeline/sequence segment must be safe.
  const segments = cmd
    .split(/(?:\|\||&&|;|\||\n)/)
    .map((s) => s.trim())
    .filter((s) => s !== '');
  if (segments.length === 0) return 'unsafe';

  for (const segment of segments) {
    if (!isSegmentSafe(segment)) return 'unsafe';
  }
  return 'safe';
}

function isSegmentSafe(segment: string): boolean {
  // strip leading env assignments: FOO=bar cmd …
  let s = segment;
  while (/^[A-Za-z_][A-Za-z0-9_]*=\S*\s+/.test(s)) {
    s = s.replace(/^[A-Za-z_][A-Za-z0-9_]*=\S*\s+/, '');
  }
  const first = s.split(/\s+/)[0] ?? '';
  if (first === '') return false;

  if (first === 'git') {
    const sub = s.split(/\s+/)[1] ?? '';
    if (!SAFE_GIT_SUBCOMMANDS.has(sub)) return false;
    return !GIT_MUTATING_ARGS.test(s.split(/\s+/).slice(2).join(' '));
  }
  if (first === 'xargs') {
    // classify what xargs would run
    const rest = s.replace(/^xargs\s+(-[a-zA-Z0-9]+\s+)*/, '');
    return rest === '' ? false : isSegmentSafe(rest);
  }

  const bareName = first.split('/').pop() ?? first;
  if (!(bareName in SAFE_COMMANDS)) return false;
  const denyFlags = SAFE_COMMANDS[bareName];
  if (denyFlags) {
    for (const re of denyFlags) {
      if (re.test(s)) return false;
    }
  }
  return true;
}
