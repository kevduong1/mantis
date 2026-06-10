import { describe, expect, it } from 'vitest';
import { Renderer } from '../src/tui/render/renderer.js';
import { FakeTerm } from './fake-term.js';

function setup(opts: { rows?: number } = {}) {
  const term = new FakeTerm({ cols: 40, rows: opts.rows ?? 10 });
  const renderer = new Renderer(term);
  return { term, renderer };
}

describe('Renderer', () => {
  it('paints an initial frame', () => {
    const { term, renderer } = setup();
    renderer.paint(['alpha', 'beta', 'gamma'], null);
    expect(term.visibleScreen()).toEqual(['alpha', 'beta', 'gamma']);
    expect(term.syncBegins).toBe(1);
    expect(term.syncEnds).toBe(1);
  });

  it('rewrites only the changed line on repaint (diff minimality)', () => {
    const { term, renderer } = setup();
    renderer.paint(['alpha', 'beta', 'gamma'], null);
    const before = term.totalBytesWritten;
    renderer.paint(['alpha', 'BETA', 'gamma'], null);
    const delta = term.writes[term.writes.length - 1] as string;

    expect(term.visibleScreen()).toEqual(['alpha', 'BETA', 'gamma']);
    expect(delta).toContain('BETA');
    expect(delta).not.toContain('alpha');
    expect(delta).not.toContain('gamma');
    // a one-line rewrite should cost far less than a full repaint
    expect(term.totalBytesWritten - before).toBeLessThan(60);
  });

  it('is a no-op write when nothing changed', () => {
    const { term, renderer } = setup();
    renderer.paint(['a', 'b'], null);
    renderer.paint(['a', 'b'], null);
    const delta = term.writes[term.writes.length - 1] as string;
    expect(delta).not.toContain('a');
    expect(term.visibleScreen()).toEqual(['a', 'b']);
  });

  it('grows and shrinks the live region', () => {
    const { term, renderer } = setup();
    renderer.paint(['a', 'b'], null);
    renderer.paint(['a', 'b', 'c', 'd'], null);
    expect(term.visibleScreen()).toEqual(['a', 'b', 'c', 'd']);
    renderer.paint(['a'], null);
    expect(term.visibleScreen()).toEqual(['a']);
  });

  it('commits finalized lines into scrollback above the live region', () => {
    const { term, renderer } = setup({ rows: 5 });
    renderer.paint(['live1', 'live2'], null);
    renderer.paint(['newlive'], null, ['done A', 'done B']);
    // committed lines + live frame; screen shows them in order
    expect(term.visibleScreen()).toEqual(['done A', 'done B', 'newlive']);

    // more commits push earlier ones toward/into scrollback
    renderer.paint(['newlive'], null, ['done C', 'done D', 'done E']);
    const all = [...term.scrollback, ...term.visibleScreen()];
    expect(all).toEqual(['done A', 'done B', 'done C', 'done D', 'done E', 'newlive']);
  });

  it('batches commit + repaint into one synchronized write', () => {
    const { term, renderer } = setup();
    renderer.paint(['live'], null);
    const writesBefore = term.writes.length;
    renderer.paint(['live'], null, ['finalized']);
    expect(term.writes.length).toBe(writesBefore + 1);
    expect(term.syncBegins).toBe(term.syncEnds);
  });

  it('repaints fully after a resize', () => {
    const { term, renderer } = setup();
    renderer.paint(['one', 'two'], null);
    renderer.handleResize();
    renderer.paint(['one', 'two'], null);
    const delta = term.writes[term.writes.length - 1] as string;
    expect(delta).toContain('one');
    expect(delta).toContain('two');
    expect(term.visibleScreen()).toEqual(['one', 'two']);
  });

  it('parks and shows the cursor at the requested position', () => {
    const { term, renderer } = setup();
    renderer.paint(['line a', 'line b', 'line c'], { row: 1, col: 3 });
    expect(term.cursorRow).toBe(1);
    expect(term.cursorCol).toBe(3);
    expect(term.cursorVisible).toBe(true);

    renderer.paint(['line a', 'line b', 'line c'], null);
    expect(term.cursorVisible).toBe(false);
  });

  it('clearLive erases the region and leaves scrollback intact', () => {
    const { term, renderer } = setup();
    renderer.paint(['live'], null, ['kept']);
    renderer.clearLive(['farewell']);
    const all = [...term.scrollback, ...term.visibleScreen()];
    expect(all).toEqual(['kept', 'farewell']);
  });

  it('scrolls naturally when the live region grows past the bottom', () => {
    const { term, renderer } = setup({ rows: 4 });
    renderer.paint(['s1'], null, ['old1', 'old2', 'old3']);
    // screen (4 rows): old1, old2, old3, s1 — now grow live region by 2
    renderer.paint(['s1', 's2', 's3'], null);
    const all = [...term.scrollback, ...term.visibleScreen()];
    expect(all).toEqual(['old1', 'old2', 'old3', 's1', 's2', 's3']);
    expect(term.scrollback.length).toBeGreaterThan(0);
  });
});
