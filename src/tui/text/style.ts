import type { ColorLevel } from '../term/caps.js';

export type Styler = (s: string) => string;

export const identity: Styler = (s) => s;

function sgr(open: string, close: string): Styler {
  return (s) => `\x1b[${open}m${s}\x1b[${close}m`;
}

/**
 * Builds a styler set for a color capability level. Components never branch
 * on color support — at level 0 every styler is the identity function.
 */
export interface Stylers {
  bold: Styler;
  dim: Styler;
  italic: Styler;
  underline: Styler;
  inverse: Styler;
  strikethrough: Styler;
  red: Styler;
  green: Styler;
  yellow: Styler;
  blue: Styler;
  magenta: Styler;
  cyan: Styler;
  white: Styler;
  gray: Styler;
  /** 256-color foreground with a 16-color fallback. */
  color256(n: number, fallback: Styler): Styler;
}

export function makeStylers(level: ColorLevel): Stylers {
  if (level === 0) {
    return {
      bold: identity,
      dim: identity,
      italic: identity,
      underline: identity,
      inverse: identity,
      strikethrough: identity,
      red: identity,
      green: identity,
      yellow: identity,
      blue: identity,
      magenta: identity,
      cyan: identity,
      white: identity,
      gray: identity,
      color256: () => identity,
    };
  }
  const base: Stylers = {
    bold: sgr('1', '22'),
    dim: sgr('2', '22'),
    italic: sgr('3', '23'),
    underline: sgr('4', '24'),
    inverse: sgr('7', '27'),
    strikethrough: sgr('9', '29'),
    red: sgr('31', '39'),
    green: sgr('32', '39'),
    yellow: sgr('33', '39'),
    blue: sgr('34', '39'),
    magenta: sgr('35', '39'),
    cyan: sgr('36', '39'),
    white: sgr('37', '39'),
    gray: sgr('90', '39'),
    color256: (n, fallback) => (level >= 256 ? sgr(`38;5;${n}`, '39') : fallback),
  };
  return base;
}
