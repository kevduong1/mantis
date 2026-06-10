import type { Theme } from '../text/theme.js';
import { truncateAnsi, wrapAnsi } from '../text/wrap.js';
import { highlightLine } from './highlight.js';

/**
 * Markdown → styled terminal lines. Streaming-tolerant by construction:
 * line-based, never throws on any prefix of a valid document, and re-parsing
 * the growing buffer each frame is cheap at chat-message sizes.
 *
 * Supported: headings, fenced code (highlighted), blockquotes, lists with
 * hanging indent, hrs, bold/italic/strikethrough/inline-code/links.
 */
export function renderMarkdown(src: string, width: number, theme: Theme): string[] {
  const out: string[] = [];
  const lines = src.replace(/\r\n?/g, '\n').split('\n');

  let inFence = false;
  let fenceLang = '';

  for (const raw of lines) {
    // fences
    const fenceMatch = /^\s*```\s*(\S*)\s*$/.exec(raw);
    if (fenceMatch) {
      if (!inFence) {
        inFence = true;
        fenceLang = fenceMatch[1] ?? '';
        out.push(theme.dim('╭─' + (fenceLang ? ` ${fenceLang} ` : '') + '─'.repeat(Math.max(0, Math.min(width, 30) - fenceLang.length - 4))));
      } else {
        inFence = false;
        out.push(theme.dim('╰' + '─'.repeat(Math.max(0, Math.min(width, 31) - 1))));
      }
      continue;
    }
    if (inFence) {
      const highlighted = highlightLine(raw, fenceLang, theme);
      out.push(truncateAnsi(`${theme.dim('│')} ${highlighted}`, width));
      continue;
    }

    // hr
    if (/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(raw)) {
      out.push(theme.dim('─'.repeat(Math.min(width, 40))));
      continue;
    }

    // headings
    const heading = /^(#{1,6})\s+(.*)$/.exec(raw);
    if (heading) {
      const level = (heading[1] as string).length;
      const text = inline(heading[2] as string, theme);
      const styled = level <= 2 ? theme.s.bold(theme.accent(text)) : theme.s.bold(text);
      out.push(...wrapAnsi(styled, width));
      if (level === 1) out.push(theme.dim('═'.repeat(Math.min(width, 40))));
      else if (level === 2) out.push(theme.dim('─'.repeat(Math.min(width, 30))));
      continue;
    }

    // blockquote
    const quote = /^\s*>\s?(.*)$/.exec(raw);
    if (quote) {
      const inner = inline(quote[1] as string, theme);
      for (const wrapped of wrapAnsi(inner, Math.max(8, width - 2))) {
        out.push(`${theme.accent('▌')} ${theme.dim(wrapped)}`);
      }
      continue;
    }

    // lists (unordered + ordered) with hanging indent
    const list = /^(\s*)([-*+]|\d{1,3}[.)])\s+(.*)$/.exec(raw);
    if (list) {
      const indent = ' '.repeat(Math.min((list[1] as string).length, 8));
      const markerRaw = list[2] as string;
      const marker = /^[-*+]$/.test(markerRaw) ? theme.accent(theme.glyphs.bullet) : theme.accent(markerRaw);
      const markerWidth = /^[-*+]$/.test(markerRaw) ? 1 : markerRaw.length;
      const body = inline(list[3] as string, theme);
      const bodyWidth = Math.max(8, width - indent.length - markerWidth - 1);
      const wrapped = wrapAnsi(body, bodyWidth);
      wrapped.forEach((seg, i) => {
        out.push(i === 0 ? `${indent}${marker} ${seg}` : `${indent}${' '.repeat(markerWidth)} ${seg}`);
      });
      continue;
    }

    // blank or paragraph
    if (raw.trim() === '') {
      out.push('');
      continue;
    }
    out.push(...wrapAnsi(inline(raw, theme), width));
  }

  // collapse runs of blank lines
  const collapsed: string[] = [];
  for (const line of out) {
    if (line === '' && collapsed[collapsed.length - 1] === '') continue;
    collapsed.push(line);
  }
  while (collapsed[0] === '') collapsed.shift();
  while (collapsed[collapsed.length - 1] === '') collapsed.pop();
  return collapsed;
}

/**
 * Inline styling. Code spans are extracted first so other markers inside
 * them stay literal. Unclosed markers are left as-is (streaming shows the
 * raw marker until its partner arrives).
 */
export function inline(text: string, theme: Theme): string {
  const codeSpans: string[] = [];
  let s = text.replace(/`([^`]+)`/g, (_, code: string) => {
    codeSpans.push(code);
    return `\u0000${codeSpans.length - 1}\u0000`;
  });

  s = s.replace(/\*\*([^*]+)\*\*/g, (_, t: string) => theme.s.bold(t));
  s = s.replace(/__([^_]+)__/g, (_, t: string) => theme.s.bold(t));
  s = s.replace(/(^|\W)\*([^*\s][^*]*)\*/g, (_, pre: string, t: string) => pre + theme.s.italic(t));
  s = s.replace(/(^|\W)_([^_\s][^_]*)_(?=\W|$)/g, (_, pre: string, t: string) => pre + theme.s.italic(t));
  s = s.replace(/~~([^~]+)~~/g, (_, t: string) => theme.s.strikethrough(t));
  s = s.replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_, label: string, url: string) =>
    `${theme.s.underline(label)} ${theme.dim(`(${url})`)}`,
  );

  s = s.replace(/\u0000(\d+)\u0000/g, (_, idx: string) => theme.s.cyan(codeSpans[Number(idx)] ?? ''));
  return s;
}
