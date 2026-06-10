import fs from 'node:fs';
import path from 'node:path';
import type { CompletionItem, CompletionProvider } from '../tui/components/autocomplete.js';

const SKIP_DIRS = new Set(['.git', 'node_modules', 'dist', 'build', 'coverage', '.next', '__pycache__', '.venv']);
const MAX_FILES = 2000;
const CACHE_TTL_MS = 5000;

/**
 * `@path` completion: type @ and a fuzzy file query. Accepting inserts the
 * bare relative path (the @ is just the trigger). File list is a lazy
 * recursive walk, cached briefly.
 */
export function filePathProvider(cwd: string): CompletionProvider {
  let cache: { files: string[]; at: number } | null = null;

  const listFiles = (): string[] => {
    if (cache && Date.now() - cache.at < CACHE_TTL_MS) return cache.files;
    const files: string[] = [];
    const walk = (dir: string, rel: string): void => {
      if (files.length >= MAX_FILES) return;
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        if (files.length >= MAX_FILES) return;
        if (entry.name.startsWith('.') && entry.name !== '.mantis') continue;
        const relPath = rel === '' ? entry.name : `${rel}/${entry.name}`;
        if (entry.isDirectory()) {
          if (!SKIP_DIRS.has(entry.name)) walk(path.join(dir, entry.name), relPath);
        } else {
          files.push(relPath);
        }
      }
    };
    walk(cwd, '');
    cache = { files, at: Date.now() };
    return files;
  };

  return {
    match(before: string): { start: number; query: string } | null {
      const m = /(^|\s)@([A-Za-z0-9_./-]*)$/.exec(before);
      if (!m) return null;
      const atIndex = before.length - (m[2] as string).length - 1;
      return { start: atIndex, query: m[2] as string };
    },
    complete(_query: string): CompletionItem[] {
      // fuzzyFilter in the popup does the ranking; we provide candidates
      return listFiles().map((f) => ({ value: `${f} `, label: f }));
    },
  };
}
