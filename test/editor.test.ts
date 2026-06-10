import { describe, expect, it } from 'vitest';
import { Editor, hardWrapSegments } from '../src/tui/components/editor.js';
import { keyEvent, type Key } from '../src/tui/term/keys.js';
import { makeTheme } from '../src/tui/text/theme.js';
import type { RenderContext } from '../src/tui/components/component.js';

const theme = makeTheme({ colors: 0, unicode: true });
const ctx: RenderContext = { width: 40, theme, focused: true };

function makeEditor(history: string[] = []) {
  const submitted: string[] = [];
  const editor = new Editor({
    onSubmit: (text) => submitted.push(text),
    history: { list: () => history, push: (t) => history.push(t) },
  });
  const type = (s: string): void => {
    editor.handleInput({ kind: 'text', text: s });
  };
  const key = (ev: Key): boolean => editor.handleInput(ev);
  return { editor, submitted, type, key, history };
}

describe('Editor', () => {
  it('types and submits, clearing afterwards', () => {
    const { editor, submitted, type, key } = makeEditor();
    type('hello world');
    key(keyEvent('enter'));
    expect(submitted).toEqual(['hello world']);
    expect(editor.isEmpty).toBe(true);
  });

  it('does not submit empty input', () => {
    const { submitted, key } = makeEditor();
    key(keyEvent('enter'));
    expect(submitted).toEqual([]);
  });

  it('inserts newlines via alt+enter, ctrl+j, and trailing backslash', () => {
    const { editor, submitted, type, key } = makeEditor();
    type('line one');
    key(keyEvent('enter', { alt: true }));
    type('line two\\');
    key(keyEvent('enter'));
    type('line three');
    key(keyEvent('j', { ctrl: true }));
    type('line four');
    expect(editor.getText()).toBe('line one\nline two\nline three\nline four');
    expect(submitted).toEqual([]);
    key(keyEvent('enter'));
    expect(submitted).toEqual(['line one\nline two\nline three\nline four']);
  });

  it('pastes multi-line text without submitting', () => {
    const { editor } = makeEditor();
    editor.handleInput({ kind: 'paste', text: 'a\nb\nc' });
    expect(editor.getText()).toBe('a\nb\nc');
  });

  it('backspace joins lines', () => {
    const { editor, type, key } = makeEditor();
    type('ab');
    key(keyEvent('enter', { alt: true }));
    type('cd');
    key(keyEvent('home'));
    key(keyEvent('backspace'));
    expect(editor.getText()).toBe('abcd');
  });

  it('moves by word and deletes word back', () => {
    const { editor, type, key } = makeEditor();
    type('foo bar baz');
    key(keyEvent('b', { alt: true })); // word left → before "baz"
    key(keyEvent('b', { alt: true })); // before "bar"
    key(keyEvent('w', { ctrl: true })); // delete "foo "
    expect(editor.getText()).toBe('bar baz');
  });

  it('kill to line start and end', () => {
    const { editor, type, key } = makeEditor();
    type('hello world');
    key(keyEvent('b', { alt: true })); // before "world"
    key(keyEvent('k', { ctrl: true }));
    expect(editor.getText()).toBe('hello ');
    type('there');
    key(keyEvent('u', { ctrl: true }));
    expect(editor.getText()).toBe('');
  });

  it('navigates history with draft stash', () => {
    const { editor, type, key } = makeEditor(['first', 'second']);
    type('draft text');
    key(keyEvent('up'));
    expect(editor.getText()).toBe('second');
    key(keyEvent('up'));
    expect(editor.getText()).toBe('first');
    key(keyEvent('down'));
    expect(editor.getText()).toBe('second');
    key(keyEvent('down'));
    expect(editor.getText()).toBe('draft text'); // draft restored
  });

  it('handles graphemes: backspace removes a whole emoji', () => {
    const { editor, type, key } = makeEditor();
    type('hi🎉');
    key(keyEvent('backspace'));
    expect(editor.getText()).toBe('hi');
  });

  it('renders prompt prefix and computes the cursor position', () => {
    const { editor, type } = makeEditor();
    type('hello');
    const lines = editor.render(ctx);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('hello');
    const cursor = editor.getCursor(ctx);
    expect(cursor).toEqual({ row: 0, col: 2 + 5 });
  });

  it('maps the cursor across soft-wrapped lines', () => {
    const { editor, type } = makeEditor();
    const long = 'x'.repeat(45); // wraps at width 40-2=38
    type(long);
    const cursor = editor.getCursor(ctx);
    expect(cursor.row).toBe(1);
    expect(cursor.col).toBe(2 + (45 - 38));
    expect(editor.render(ctx)).toHaveLength(2);
  });

  it('exposes autocomplete hooks', () => {
    const { editor, type } = makeEditor();
    type('/mod');
    expect(editor.textBeforeCursor()).toBe('/mod');
    editor.replaceBeforeCursor(0, '/model ');
    expect(editor.getText()).toBe('/model ');
  });
});

describe('hardWrapSegments', () => {
  it('wraps by display width including wide chars', () => {
    expect(hardWrapSegments('abcdef', 3)).toEqual(['abc', 'def']);
    expect(hardWrapSegments('你好世界', 4)).toEqual(['你好', '世界']);
    expect(hardWrapSegments('', 10)).toEqual(['']);
  });
});
