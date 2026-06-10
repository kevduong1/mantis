/**
 * Per-language symbol-line regexes for outline extraction (zero-dep: no
 * tree-sitter). Patterns match lines that DECLARE a symbol; precision over
 * recall — a missed helper is fine, a screen of false positives is not.
 * Patterns must not use the /g flag (RegExp.test would become stateful).
 */
export interface LangSpec {
  exts: string[];
  patterns: RegExp[];
}

const TS_JS: LangSpec = {
  exts: ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.mts', '.cts'],
  patterns: [
    /^\s*(?:export\s+)?(?:default\s+)?(?:declare\s+)?(?:abstract\s+)?(?:async\s+)?(?:function\*?|class|interface|enum)\s+[\w$]+/,
    /^\s*(?:export\s+)?(?:declare\s+)?type\s+[\w$]+\s*=/,
    /^\s*export\s+(?:const|let|var)\s+[\w$]+/,
    // class methods/constructors: indented, name(args) ending in `{` — keyword
    // statements (if/for/while/…) are excluded by the lookahead
    /^\s{2,}(?!if\b|for\b|while\b|switch\b|catch\b|return\b|else\b|new\b|await\b|typeof\b|super\b)(?:(?:public|private|protected|static|override|readonly|async|get|set)\s+)*[\w$]+\s*(?:<[^>]*>)?\([^)]*\)\s*(?::[^{;]+)?\{\s*$/,
  ],
};

const PYTHON: LangSpec = {
  exts: ['.py'],
  patterns: [/^\s*(?:async\s+)?def\s+\w+/, /^\s*class\s+\w+/],
};

const GO: LangSpec = {
  exts: ['.go'],
  patterns: [/^func\s+(?:\([^)]+\)\s+)?\w+/, /^type\s+\w+/],
};

const RUST: LangSpec = {
  exts: ['.rs'],
  patterns: [
    /^\s*(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?(?:unsafe\s+)?(?:fn|struct|enum|trait|mod|const|static|type)\s+\w+/,
    /^\s*impl\b/,
  ],
};

const RUBY: LangSpec = {
  exts: ['.rb'],
  patterns: [/^\s*(?:def|class|module)\s+\w/],
};

const C_CPP: LangSpec = {
  exts: ['.c', '.h', '.cpp', '.hpp', '.cc', '.hh', '.cxx'],
  patterns: [
    // function definitions at column 0: "ret_type name(args) {" (no trailing ;)
    /^\w[\w\s*&:<>,]*\s[*&]?\w+\s*\([^;]*\)\s*\{?\s*$/,
    /^(?:typedef|struct|enum|union)\b/,
    /^#define\s+\w+/,
  ],
};

const JAVA_CSHARP: LangSpec = {
  exts: ['.java', '.cs'],
  patterns: [
    /^\s*(?:(?:public|private|protected|internal|static|final|abstract|sealed|partial)\s+)*(?:class|interface|enum|record|struct)\s+\w+/,
    /^\s{2,}(?!if\b|for\b|while\b|switch\b|catch\b|return\b|else\b|new\b)(?:(?:public|private|protected|internal|static|final|abstract|override|async|virtual)\s+)+[\w<>[\],\s]+\s\w+\s*\([^)]*\)\s*\{?\s*$/,
  ],
};

const MARKDOWN: LangSpec = {
  exts: ['.md', '.markdown'],
  patterns: [/^#{1,4}\s+\S/],
};

const SPECS: LangSpec[] = [TS_JS, PYTHON, GO, RUST, RUBY, C_CPP, JAVA_CSHARP, MARKDOWN];

const byExt = new Map<string, LangSpec>();
for (const spec of SPECS) {
  for (const ext of spec.exts) byExt.set(ext, spec);
}

export function specForExt(ext: string): LangSpec | undefined {
  return byExt.get(ext.toLowerCase());
}
