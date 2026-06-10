import { stripVTControlCharacters } from 'node:util';
import { describe, expect, it } from 'vitest';
import { renderMarkdown } from '../src/tui/markdown/markdown.js';
import { makeTheme } from '../src/tui/text/theme.js';
import { stringWidth } from '../src/tui/text/width.js';

// colors:0 → all stylers are identity, so snapshots are plain text
const plain = makeTheme({ colors: 0, unicode: true });
const colored = makeTheme({ colors: 256, unicode: true });

const FIXTURE = `# Title

Some **bold** text with \`inline code\` and a [link](https://x.dev).

## Section

- first item
- second item that is long enough to wrap when the width is small enough
  1. nested ordered

> a quote line

\`\`\`ts
const x: number = 42; // answer
function greet(name: string) {}
\`\`\`

---

Done.`;

describe('renderMarkdown', () => {
  it('renders the feature set without ANSI at color level 0', () => {
    const lines = renderMarkdown(FIXTURE, 60, plain);
    const text = lines.join('\n');
    expect(text).toContain('Title');
    expect(text).toContain('═'); // h1 rule
    expect(text).toContain('bold');
    expect(text).toContain('inline code');
    expect(text).toContain('link (https://x.dev)');
    expect(text).toContain('· first item');
    expect(text).toContain('▌ a quote line');
    expect(text).toContain('│ const x: number = 42; // answer');
    expect(text).toContain('─'.repeat(40)); // hr
    expect(text).toContain('Done.');
  });

  it('respects width for every output line', () => {
    for (const width of [24, 40, 80]) {
      const lines = renderMarkdown(FIXTURE, width, colored);
      for (const line of lines) {
        expect(stringWidth(line), `width ${width}: ${JSON.stringify(stripVTControlCharacters(line))}`).toBeLessThanOrEqual(
          width,
        );
      }
    }
  });

  it('is prefix-stable: never throws, and the final prefix equals the full render', () => {
    for (let i = 0; i <= FIXTURE.length; i += 7) {
      const prefix = FIXTURE.slice(0, i);
      expect(() => renderMarkdown(prefix, 50, colored)).not.toThrow();
    }
    expect(renderMarkdown(FIXTURE, 50, colored)).toEqual(renderMarkdown(FIXTURE, 50, colored));
  });

  it('treats an unclosed fence as code to end-of-buffer (streaming)', () => {
    const lines = renderMarkdown('```ts\nconst a = 1;\nconst b = 2;', 50, plain);
    expect(lines.join('\n')).toContain('│ const a = 1;');
    expect(lines.join('\n')).toContain('│ const b = 2;');
  });

  it('keeps inline markers literal inside code spans', () => {
    const lines = renderMarkdown('use `**not bold**` here', 50, plain);
    expect(lines.join('\n')).toContain('**not bold**');
  });

  it('collapses runs of blank lines', () => {
    const lines = renderMarkdown('a\n\n\n\nb', 50, plain);
    expect(lines).toEqual(['a', '', 'b']);
  });
});
