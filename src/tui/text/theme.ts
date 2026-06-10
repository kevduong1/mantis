import type { Caps } from '../term/caps.js';
import { makeStylers, type Styler, type Stylers } from './style.js';

export interface Glyphs {
  spinner: string[];
  check: string;
  cross: string;
  bullet: string;
  pointer: string;
  ellipsis: string;
  todoPending: string;
  todoActive: string;
  todoDone: string;
  promptArrow: string;
}

const UNICODE_GLYPHS: Glyphs = {
  spinner: ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'],
  check: '✓',
  cross: '✗',
  bullet: '·',
  pointer: '❯',
  ellipsis: '…',
  todoPending: '☐',
  todoActive: '◐',
  todoDone: '☑',
  promptArrow: '›',
};

const ASCII_GLYPHS: Glyphs = {
  spinner: ['-', '\\', '|', '/'],
  check: 'ok',
  cross: 'x',
  bullet: '*',
  pointer: '>',
  ellipsis: '...',
  todoPending: '[ ]',
  todoActive: '[~]',
  todoDone: '[x]',
  promptArrow: '>',
};

export interface Theme {
  s: Stylers;
  glyphs: Glyphs;
  accent: Styler;
  dim: Styler;
  error: Styler;
  success: Styler;
  warning: Styler;
  userEcho: Styler;
  toolName: Styler;
  selection: Styler;
}

export function makeTheme(caps: Caps): Theme {
  const s = makeStylers(caps.colors);
  return {
    s,
    glyphs: caps.unicode ? UNICODE_GLYPHS : ASCII_GLYPHS,
    accent: s.color256(75, s.cyan), // sky blue
    dim: s.dim,
    error: s.red,
    success: s.green,
    warning: s.yellow,
    userEcho: s.color256(245, s.gray),
    toolName: s.cyan,
    selection: s.inverse,
  };
}
