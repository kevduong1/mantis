import fs from 'node:fs/promises';
import path from 'node:path';

export async function ensureDir(dir: string): Promise<void> {
  await fs.mkdir(dir, { recursive: true });
}

export async function fileExists(p: string): Promise<boolean> {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

/** Sniffs the first 8KB for NUL bytes — the classic binary heuristic. */
export async function isBinaryFile(p: string): Promise<boolean> {
  const handle = await fs.open(p, 'r');
  try {
    const buf = Buffer.alloc(8192);
    const { bytesRead } = await handle.read(buf, 0, buf.length, 0);
    for (let i = 0; i < bytesRead; i++) {
      if (buf[i] === 0) return true;
    }
    return false;
  } finally {
    await handle.close();
  }
}

/** Write via temp file + rename so readers never observe a partial file. */
export async function atomicWrite(p: string, content: string): Promise<void> {
  await ensureDir(path.dirname(p));
  const tmp = `${p}.${process.pid}.tmp`;
  await fs.writeFile(tmp, content, 'utf8');
  await fs.rename(tmp, p);
}
