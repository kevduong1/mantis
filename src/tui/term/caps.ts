export type ColorLevel = 0 | 16 | 256 | 16_777_216;

export interface Caps {
  colors: ColorLevel;
  unicode: boolean;
}

export function detectCaps(env: NodeJS.ProcessEnv = process.env, isTTY = process.stdout.isTTY): Caps {
  return { colors: detectColors(env, isTTY), unicode: detectUnicode(env) };
}

function detectColors(env: NodeJS.ProcessEnv, isTTY: boolean | undefined): ColorLevel {
  if (env.NO_COLOR) return 0;
  if (env.FORCE_COLOR && env.FORCE_COLOR !== '0') return 256;
  if (!isTTY) return 0;
  if (env.TERM === 'dumb') return 0;
  if (env.COLORTERM === 'truecolor' || env.COLORTERM === '24bit') return 16_777_216;
  if (env.TERM?.includes('256color')) return 256;
  if (env.TERM_PROGRAM === 'iTerm.app' || env.TERM_PROGRAM === 'vscode') return 256;
  return 16;
}

function detectUnicode(env: NodeJS.ProcessEnv): boolean {
  const locale = env.LC_ALL || env.LC_CTYPE || env.LANG || '';
  if (/utf-?8/i.test(locale)) return true;
  // Modern terminal emulators handle unicode regardless of locale.
  return Boolean(env.TERM_PROGRAM || env.WT_SESSION || env.KITTY_WINDOW_ID);
}
