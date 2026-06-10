import type { Theme } from '../text/theme.js';

/**
 * Best-effort single-pass line highlighter driven by tiny per-language
 * configs. Line-local by design (no cross-line state) — good enough for
 * terminal code blocks, ~zero cost.
 */
interface LangConfig {
  keywords: Set<string>;
  lineComment?: string;
  stringDelims: string[];
}

const TS_KEYWORDS = new Set(
  'const let var function return if else for while do switch case break continue class extends implements interface type enum import export from default new this super async await try catch finally throw typeof instanceof in of as is keyof readonly static public private protected void null undefined true false'.split(
    ' ',
  ),
);

const LANGS: Record<string, LangConfig> = {
  ts: { keywords: TS_KEYWORDS, lineComment: '//', stringDelims: ['"', "'", '`'] },
  js: { keywords: TS_KEYWORDS, lineComment: '//', stringDelims: ['"', "'", '`'] },
  typescript: { keywords: TS_KEYWORDS, lineComment: '//', stringDelims: ['"', "'", '`'] },
  javascript: { keywords: TS_KEYWORDS, lineComment: '//', stringDelims: ['"', "'", '`'] },
  tsx: { keywords: TS_KEYWORDS, lineComment: '//', stringDelims: ['"', "'", '`'] },
  jsx: { keywords: TS_KEYWORDS, lineComment: '//', stringDelims: ['"', "'", '`'] },
  json: { keywords: new Set(['true', 'false', 'null']), stringDelims: ['"'] },
  python: {
    keywords: new Set(
      'def return if elif else for while in not and or is None True False class import from as with try except finally raise lambda yield pass break continue global nonlocal assert del async await'.split(
        ' ',
      ),
    ),
    lineComment: '#',
    stringDelims: ['"', "'"],
  },
  py: {
    keywords: new Set('def return if elif else for while in not and or is None True False class import from'.split(' ')),
    lineComment: '#',
    stringDelims: ['"', "'"],
  },
  bash: {
    keywords: new Set('if then else elif fi for while do done case esac function in echo exit return local export'.split(' ')),
    lineComment: '#',
    stringDelims: ['"', "'"],
  },
  sh: {
    keywords: new Set('if then else elif fi for while do done case esac function in echo exit return local export'.split(' ')),
    lineComment: '#',
    stringDelims: ['"', "'"],
  },
  go: {
    keywords: new Set(
      'func return if else for range switch case break continue type struct interface map chan go defer select package import var const nil true false'.split(' '),
    ),
    lineComment: '//',
    stringDelims: ['"', '`'],
  },
  rust: {
    keywords: new Set(
      'fn return if else for while loop match impl trait struct enum let mut pub use mod crate self super where async await move ref dyn Box Some None Ok Err true false'.split(' '),
    ),
    lineComment: '//',
    stringDelims: ['"'],
  },
};

const NUMBER_RE = /^\d[\d_]*(\.\d+)?([eE][+-]?\d+)?$/;
const WORD_RE = /[A-Za-z_$][A-Za-z0-9_$]*/y;

export function highlightLine(line: string, lang: string, theme: Theme): string {
  if (lang === 'diff') {
    if (line.startsWith('+')) return theme.success(line);
    if (line.startsWith('-')) return theme.error(line);
    if (line.startsWith('@@')) return theme.accent(line);
    return line;
  }
  const config = LANGS[lang.toLowerCase()];
  if (!config) return theme.dim(line);

  let out = '';
  let i = 0;
  while (i < line.length) {
    const ch = line[i] as string;

    // line comment → rest of line
    if (config.lineComment && line.startsWith(config.lineComment, i)) {
      out += theme.dim(line.slice(i));
      break;
    }
    // string
    if (config.stringDelims.includes(ch)) {
      let j = i + 1;
      while (j < line.length) {
        if (line[j] === '\\') {
          j += 2;
          continue;
        }
        if (line[j] === ch) break;
        j++;
      }
      const segment = line.slice(i, Math.min(j + 1, line.length));
      out += theme.s.green(segment);
      i += segment.length;
      continue;
    }
    // word: keyword / number / function call / identifier
    WORD_RE.lastIndex = i;
    const wordMatch = WORD_RE.exec(line);
    if (wordMatch && wordMatch.index === i) {
      const word = wordMatch[0];
      if (config.keywords.has(word)) {
        out += theme.s.magenta(word);
      } else if (line[i + word.length] === '(') {
        out += theme.s.cyan(word);
      } else if (NUMBER_RE.test(word)) {
        out += theme.s.yellow(word);
      } else {
        out += word;
      }
      i += word.length;
      continue;
    }
    // bare number
    if (/\d/.test(ch)) {
      let j = i;
      while (j < line.length && /[\d._eE+-]/.test(line[j] as string)) j++;
      out += theme.s.yellow(line.slice(i, j));
      i = j;
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}
