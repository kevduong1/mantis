import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KeyDecoder, keyEvent, utf8SafeLength, type Key } from '../src/tui/term/keys.js';

function decode(...chunks: Array<string | Buffer>): Key[] {
  const out: Key[] = [];
  const decoder = new KeyDecoder((ev) => out.push(ev));
  for (const c of chunks) decoder.feed(typeof c === 'string' ? Buffer.from(c, 'latin1') : c);
  decoder.dispose();
  return out;
}

describe('KeyDecoder', () => {
  it('decodes plain text runs as single events', () => {
    expect(decode('abc')).toEqual([{ kind: 'text', text: 'abc' }]);
  });

  it('decodes UTF-8 text including multibyte', () => {
    expect(decode(Buffer.from('héllo', 'utf8'))).toEqual([{ kind: 'text', text: 'héllo' }]);
  });

  it('reassembles a multibyte char split across chunks', () => {
    const bytes = Buffer.from('é', 'utf8'); // 0xC3 0xA9
    const events = decode(bytes.subarray(0, 1), bytes.subarray(1));
    expect(events).toEqual([{ kind: 'text', text: 'é' }]);
  });

  it('decodes enter, tab, backspace', () => {
    expect(decode('\r')).toEqual([keyEvent('enter')]);
    expect(decode('\t')).toEqual([keyEvent('tab')]);
    expect(decode('\x7f')).toEqual([keyEvent('backspace')]);
  });

  it('decodes ctrl+letter C0 bytes', () => {
    expect(decode('\x01')).toEqual([keyEvent('a', { ctrl: true })]);
    expect(decode('\x17')).toEqual([keyEvent('w', { ctrl: true })]);
    expect(decode('\x0a')).toEqual([keyEvent('j', { ctrl: true })]);
  });

  it('decodes arrows in CSI and SS3 flavors', () => {
    expect(decode('\x1b[A')).toEqual([keyEvent('up')]);
    expect(decode('\x1bOB')).toEqual([keyEvent('down')]);
  });

  it('decodes modifier combos', () => {
    expect(decode('\x1b[1;5C')).toEqual([keyEvent('right', { ctrl: true })]);
    expect(decode('\x1b[1;3D')).toEqual([keyEvent('left', { alt: true })]);
    expect(decode('\x1b[1;2A')).toEqual([keyEvent('up', { shift: true })]);
  });

  it('decodes home/end across all flavors', () => {
    expect(decode('\x1b[H')).toEqual([keyEvent('home')]);
    expect(decode('\x1b[F')).toEqual([keyEvent('end')]);
    expect(decode('\x1bOH')).toEqual([keyEvent('home')]);
    expect(decode('\x1b[1~')).toEqual([keyEvent('home')]);
    expect(decode('\x1b[4~')).toEqual([keyEvent('end')]);
    expect(decode('\x1b[7~')).toEqual([keyEvent('home')]);
  });

  it('decodes delete and page keys', () => {
    expect(decode('\x1b[3~')).toEqual([keyEvent('delete')]);
    expect(decode('\x1b[5~')).toEqual([keyEvent('pageup')]);
    expect(decode('\x1b[6~')).toEqual([keyEvent('pagedown')]);
  });

  it('decodes shift+tab', () => {
    expect(decode('\x1b[Z')).toEqual([keyEvent('tab', { shift: true })]);
  });

  it('decodes alt+char and alt+enter', () => {
    expect(decode('\x1bb')).toEqual([keyEvent('b', { alt: true })]);
    expect(decode('\x1b\r')).toEqual([keyEvent('enter', { alt: true })]);
    expect(decode('\x1b\x7f')).toEqual([keyEvent('backspace', { alt: true })]);
  });

  it('decodes kitty-protocol shift+enter and xterm modifyOtherKeys', () => {
    expect(decode('\x1b[13;2u')).toEqual([keyEvent('enter', { shift: true })]);
    expect(decode('\x1b[27;2;13~')).toEqual([keyEvent('enter', { shift: true })]);
  });

  it('accumulates bracketed paste into one event', () => {
    expect(decode('\x1b[200~hello\nworld\x1b[201~')).toEqual([{ kind: 'paste', text: 'hello\nworld' }]);
  });

  it('handles paste split across chunks (terminator straddles the boundary)', () => {
    const full = Buffer.from('\x1b[200~chunk one\nchunk two\x1b[201~', 'latin1');
    for (const split of [7, 12, full.length - 3]) {
      const events = decode(full.subarray(0, split), full.subarray(split));
      expect(events).toEqual([{ kind: 'paste', text: 'chunk one\nchunk two' }]);
    }
  });

  it('normalizes CRLF inside pastes', () => {
    expect(decode('\x1b[200~a\r\nb\rc\x1b[201~')).toEqual([{ kind: 'paste', text: 'a\nb\nc' }]);
  });

  it('separates text around control sequences', () => {
    expect(decode('ab\x1b[Acd')).toEqual([
      { kind: 'text', text: 'ab' },
      keyEvent('up'),
      { kind: 'text', text: 'cd' },
    ]);
  });
});

describe('lone ESC disambiguation', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('emits escape after the timeout when nothing follows', () => {
    const out: Key[] = [];
    const decoder = new KeyDecoder((ev) => out.push(ev), { escTimeoutMs: 35 });
    decoder.feed(Buffer.from('\x1b'));
    expect(out).toEqual([]);
    vi.advanceTimersByTime(40);
    expect(out).toEqual([keyEvent('escape')]);
    decoder.dispose();
  });

  it('does not emit escape when the sequence continues in the next chunk', () => {
    const out: Key[] = [];
    const decoder = new KeyDecoder((ev) => out.push(ev), { escTimeoutMs: 35 });
    decoder.feed(Buffer.from('\x1b'));
    vi.advanceTimersByTime(10);
    decoder.feed(Buffer.from('[A'));
    vi.advanceTimersByTime(100);
    expect(out).toEqual([keyEvent('up')]);
    decoder.dispose();
  });
});

describe('utf8SafeLength', () => {
  it('returns full length for complete sequences', () => {
    const buf = Buffer.from('héllo', 'utf8');
    expect(utf8SafeLength(buf)).toBe(buf.length);
  });
  it('excludes a trailing incomplete sequence', () => {
    const e = Buffer.from('é', 'utf8');
    expect(utf8SafeLength(Buffer.concat([Buffer.from('a'), e.subarray(0, 1)]))).toBe(1);
  });
  it('handles a 4-byte emoji split', () => {
    const emoji = Buffer.from('🎉', 'utf8');
    expect(utf8SafeLength(emoji.subarray(0, 2))).toBe(0);
    expect(utf8SafeLength(emoji)).toBe(4);
  });
});
