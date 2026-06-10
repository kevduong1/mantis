import fs from 'node:fs/promises';
import path from 'node:path';
import { tailTruncate } from '../tools/truncate.js';

const DOC_NAMES = ['MANTIS.md', 'AGENTS.md', 'CLAUDE.md'];
const MAX_DOC_TOKENS = 2000;

/** First project doc found (MANTIS.md > AGENTS.md > CLAUDE.md), token-capped. */
export async function loadProjectDoc(cwd: string): Promise<{ name: string; content: string } | null> {
  for (const name of DOC_NAMES) {
    try {
      const raw = await fs.readFile(path.join(cwd, name), 'utf8');
      if (raw.trim() === '') continue;
      const { text, truncated } = tailTruncate(raw.trim(), MAX_DOC_TOKENS);
      return { name, content: truncated ? `${text}\n[project doc truncated]` : text };
    } catch {
      // try next
    }
  }
  return null;
}
