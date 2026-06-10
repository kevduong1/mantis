/**
 * Compact repo orientation map: a compressed directory tree plus one-line
 * symbol summaries for the most relevant files. Injected as a synthetic user
 * message (never the system prompt) so it compacts away under pressure.
 * Zero-dep: tree from the globber walk, symbols from the outline regexes.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { estimateTokens } from '../../util/tokens.js';
import { extractOutline } from './outline.js';
import { specForExt } from './lang.js';
import type { FileDiscoveryBackend } from './types.js';

const MAX_WALK_FILES = 5000;
const MAX_NAMES_PER_DIR = 6;
const MAX_OUTLINED_FILES = 40;
const MAX_SYMBOLS_PER_FILE = 8;
const MAX_OUTLINE_FILE_BYTES = 1024 * 1024;

export interface RepoMapOptions {
  cwd: string;
  discovery: FileDiscoveryBackend;
  budgetTokens: number;
  signal: AbortSignal;
}

export interface RepoMapResult {
  text: string;
  tokens: number;
  fileCount: number;
}

/** Pulls a display name out of a declaration line; null = skip the symbol. */
export function symbolName(declaration: string): string | null {
  const heading = declaration.match(/^#{1,4}\s+(.{1,40})/);
  if (heading) return `"${(heading[1] as string).trim()}"`;
  const keyword = declaration.match(
    /(?:function\*?|class|interface|enum|trait|struct|mod|module|impl|fn|def|func|type)\s+([\w$]+)/,
  );
  if (keyword) return keyword[1] as string;
  const decl = declaration.match(/(?:const|let|var|static)\s+([\w$]+)/);
  if (decl) return decl[1] as string;
  const method = declaration.match(/^(?:(?:public|private|protected|static|override|readonly|async|get|set)\s+)*([\w$]+)\s*(?:<[^>]*>)?\(/);
  if (method) return method[1] as string;
  return null;
}

/** Files ranked for symbol outlining: recent, shallow, src-ish first; tests last. */
function rankFiles(paths: string[]): string[] {
  return paths
    .map((p, idx) => {
      const depth = p.split('/').length;
      let score = idx + depth * 5;
      if (p.startsWith('src/') || p.startsWith('lib/')) score -= 15;
      if (/(^|\/)(test|tests|__tests__|spec)(\/|\.)/.test(p)) score += 60;
      return { p, score };
    })
    .sort((a, b) => a.score - b.score)
    .map((e) => e.p);
}

export async function buildRepoMap(opts: RepoMapOptions): Promise<RepoMapResult | null> {
  const { paths } = await opts.discovery.glob(
    { pattern: '**/*', path: opts.cwd, maxResults: MAX_WALK_FILES },
    opts.signal,
  );
  if (paths.length === 0) return null;

  const trailer = '[repo map — outline <file> shows a file\'s structure; glob lists all files]';
  let budget = opts.budgetTokens - estimateTokens(trailer);

  // --- tree section: one line per directory, newest files first ---
  const byDir = new Map<string, string[]>();
  for (const p of paths) {
    const dir = path.dirname(p);
    const list = byDir.get(dir) ?? [];
    list.push(path.basename(p));
    byDir.set(dir, list);
  }
  const dirs = [...byDir.keys()].sort();
  const treeLines: string[] = [];
  let dirsShown = 0;
  const treeBudget = Math.round(budget * 0.7);
  let treeTokens = 0;
  for (const dir of dirs) {
    const files = byDir.get(dir) as string[];
    const shown = files.slice(0, MAX_NAMES_PER_DIR).join(' ');
    const rest = files.length - Math.min(files.length, MAX_NAMES_PER_DIR);
    const line = `${dir === '.' ? './' : `${dir}/`}: ${shown}${rest > 0 ? ` …(+${rest})` : ''}`;
    const cost = estimateTokens(line) + 1;
    if (treeTokens + cost > treeBudget && treeLines.length > 0) break;
    treeLines.push(line);
    treeTokens += cost;
    dirsShown++;
  }
  if (dirsShown < dirs.length) {
    treeLines.push(`[+${dirs.length - dirsShown} more dirs — use glob]`);
    treeTokens += 8;
  }
  budget -= treeTokens;

  // --- symbol section: one line per ranked file while budget lasts ---
  const symbolLines: string[] = [];
  let symbolTokens = 0;
  if (budget > 40) {
    const header = 'key symbols:';
    symbolLines.push(header);
    symbolTokens += estimateTokens(header) + 1;
    let outlined = 0;
    for (const rel of rankFiles(paths)) {
      if (outlined >= MAX_OUTLINED_FILES || budget - symbolTokens < 20) break;
      if (opts.signal.aborted) break;
      const ext = path.extname(rel);
      if (!specForExt(ext)) continue;
      let content: string;
      try {
        const abs = path.join(opts.cwd, rel);
        const st = await fs.stat(abs);
        if (st.size > MAX_OUTLINE_FILE_BYTES) continue;
        content = await fs.readFile(abs, 'utf8');
      } catch {
        continue;
      }
      outlined++;
      const entries = extractOutline(content, ext) ?? [];
      const names: string[] = [];
      for (const entry of entries) {
        const name = symbolName(entry.text);
        if (name && !names.includes(name)) names.push(name);
        if (names.length >= MAX_SYMBOLS_PER_FILE) break;
      }
      if (names.length === 0) continue;
      const extra = entries.length - names.length;
      const line = `${rel}: ${names.join(' ')}${extra > 0 ? ` (+${extra})` : ''}`;
      const cost = estimateTokens(line) + 1;
      if (symbolTokens + cost > budget) continue;
      symbolLines.push(line);
      symbolTokens += cost;
    }
    if (symbolLines.length === 1) symbolLines.pop(); // header with no entries
  }

  const text = [...treeLines, ...symbolLines, trailer].join('\n');
  return { text, tokens: estimateTokens(text), fileCount: paths.length };
}
