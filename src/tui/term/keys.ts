/**
 * Raw-byte → Key event decoder. Stateful across chunks: escape sequences,
 * UTF-8 code points, and bracketed pastes may split at any byte boundary.
 */

export type Key =
  | { kind: 'text'; text: string }
  | { kind: 'key'; name: string; ctrl: boolean; alt: boolean; shift: boolean }
  | { kind: 'paste'; text: string };

export function keyEvent(name: string, mods: Partial<{ ctrl: boolean; alt: boolean; shift: boolean }> = {}): Key {
  return { kind: 'key', name, ctrl: mods.ctrl ?? false, alt: mods.alt ?? false, shift: mods.shift ?? false };
}

const PASTE_END = Buffer.from('\x1b[201~');

type State = 'ground' | 'esc' | 'csi' | 'ss3' | 'paste';

export class KeyDecoder {
  private state: State = 'ground';
  private csiParams = '';
  private textBytes: number[] = [];
  private pasteBytes: number[] = [];
  private escTimer: NodeJS.Timeout | null = null;
  private readonly escTimeoutMs: number;

  constructor(
    private emit: (ev: Key) => void,
    opts: { escTimeoutMs?: number } = {},
  ) {
    this.escTimeoutMs = opts.escTimeoutMs ?? 35;
  }

  feed(chunk: Buffer): void {
    this.clearEscTimer();
    for (let i = 0; i < chunk.length; i++) {
      this.feedByte(chunk[i] as number);
    }
    if (this.state === 'ground') this.flushText();
    if (this.state === 'esc') this.armEscTimer();
  }

  dispose(): void {
    this.clearEscTimer();
  }

  private feedByte(b: number): void {
    switch (this.state) {
      case 'ground':
        this.groundByte(b);
        return;
      case 'esc':
        this.escByte(b);
        return;
      case 'csi':
        this.csiByte(b);
        return;
      case 'ss3':
        this.ss3Byte(b);
        return;
      case 'paste':
        this.pasteByte(b);
        return;
    }
  }

  // -- ground ---------------------------------------------------------------

  private groundByte(b: number): void {
    if (b === 0x1b) {
      this.flushText();
      this.state = 'esc';
      return;
    }
    if (b === 0x0d) {
      this.flushText();
      this.emit(keyEvent('enter'));
      return;
    }
    if (b === 0x09) {
      this.flushText();
      this.emit(keyEvent('tab'));
      return;
    }
    if (b === 0x7f) {
      this.flushText();
      this.emit(keyEvent('backspace'));
      return;
    }
    if (b < 0x20) {
      this.flushText();
      // C0 control: 0x01..0x1a → ctrl+a..ctrl+z (0x0a = ctrl+j)
      if (b >= 0x01 && b <= 0x1a) {
        this.emit(keyEvent(String.fromCharCode(0x60 + b), { ctrl: true }));
      }
      return;
    }
    this.textBytes.push(b);
  }

  private flushText(): void {
    if (this.textBytes.length === 0) return;
    const buf = Buffer.from(this.textBytes);
    const safeLen = utf8SafeLength(buf);
    if (safeLen === 0) return; // keep incomplete sequence buffered
    const text = buf.subarray(0, safeLen).toString('utf8');
    this.textBytes = [...buf.subarray(safeLen)];
    if (text.length > 0) this.emit({ kind: 'text', text });
  }

  // -- escape ---------------------------------------------------------------

  private escByte(b: number): void {
    if (b === 0x5b) {
      this.state = 'csi';
      this.csiParams = '';
      return;
    }
    if (b === 0x4f) {
      this.state = 'ss3';
      return;
    }
    if (b === 0x1b) {
      // ESC ESC: emit one escape, stay in esc state for the second.
      this.emit(keyEvent('escape'));
      return;
    }
    this.state = 'ground';
    if (b === 0x0d) {
      this.emit(keyEvent('enter', { alt: true }));
      return;
    }
    if (b === 0x7f) {
      this.emit(keyEvent('backspace', { alt: true }));
      return;
    }
    if (b >= 0x20) {
      // ESC <printable> = alt+char (decode single byte; alt combos are ASCII)
      this.emit(keyEvent(String.fromCharCode(b).toLowerCase(), { alt: true, shift: b >= 0x41 && b <= 0x5a }));
      return;
    }
    // ESC + control byte: emit escape then reprocess
    this.emit(keyEvent('escape'));
    this.groundByte(b);
  }

  private armEscTimer(): void {
    this.escTimer = setTimeout(() => {
      if (this.state === 'esc') {
        this.state = 'ground';
        this.emit(keyEvent('escape'));
      }
      this.escTimer = null;
    }, this.escTimeoutMs);
    this.escTimer.unref?.();
  }

  private clearEscTimer(): void {
    if (this.escTimer) {
      clearTimeout(this.escTimer);
      this.escTimer = null;
    }
  }

  // -- CSI ------------------------------------------------------------------

  private csiByte(b: number): void {
    // parameter / intermediate bytes
    if ((b >= 0x30 && b <= 0x3f) || (b >= 0x20 && b <= 0x2f)) {
      this.csiParams += String.fromCharCode(b);
      return;
    }
    // final byte
    this.state = 'ground';
    const params = this.csiParams;
    this.csiParams = '';
    const final = String.fromCharCode(b);

    if (final === '~') {
      this.csiTilde(params);
      return;
    }
    if (final === 'u') {
      this.csiKitty(params);
      return;
    }

    const mods = modifiersFrom(params);
    switch (final) {
      case 'A':
        this.emit(keyEvent('up', mods));
        return;
      case 'B':
        this.emit(keyEvent('down', mods));
        return;
      case 'C':
        this.emit(keyEvent('right', mods));
        return;
      case 'D':
        this.emit(keyEvent('left', mods));
        return;
      case 'H':
        this.emit(keyEvent('home', mods));
        return;
      case 'F':
        this.emit(keyEvent('end', mods));
        return;
      case 'Z':
        this.emit(keyEvent('tab', { shift: true }));
        return;
      default:
        // unknown CSI — swallow
        return;
    }
  }

  private csiTilde(params: string): void {
    const parts = params.split(';');
    const code = Number(parts[0] || '0');

    if (code === 200) {
      this.state = 'paste';
      this.pasteBytes = [];
      return;
    }
    if (code === 27) {
      // xterm modifyOtherKeys: 27;<mods>;<codepoint>~
      const mods = modBits(Number(parts[1] || '1'));
      const cp = Number(parts[2] || '0');
      this.emitCodepointKey(cp, mods);
      return;
    }

    const mods = modifiersFrom(parts[1] ? `1;${parts[1]}` : '');
    const name = {
      1: 'home',
      2: 'insert',
      3: 'delete',
      4: 'end',
      5: 'pageup',
      6: 'pagedown',
      7: 'home',
      8: 'end',
    }[code];
    if (name) this.emit(keyEvent(name, mods));
  }

  private csiKitty(params: string): void {
    // kitty keyboard protocol: <codepoint>;<mods>u
    const parts = params.split(';');
    const cp = Number(parts[0] || '0');
    const mods = modBits(Number(parts[1] || '1'));
    this.emitCodepointKey(cp, mods);
  }

  private emitCodepointKey(cp: number, mods: { ctrl: boolean; alt: boolean; shift: boolean }): void {
    if (cp === 13) {
      this.emit(keyEvent('enter', mods));
      return;
    }
    if (cp === 9) {
      this.emit(keyEvent('tab', mods));
      return;
    }
    if (cp === 27) {
      this.emit(keyEvent('escape', mods));
      return;
    }
    if (cp === 127 || cp === 8) {
      this.emit(keyEvent('backspace', mods));
      return;
    }
    if (cp >= 0x20) {
      const ch = String.fromCodePoint(cp);
      if (mods.ctrl || mods.alt) {
        this.emit(keyEvent(ch.toLowerCase(), mods));
      } else {
        this.emit({ kind: 'text', text: ch });
      }
    }
  }

  // -- SS3 ------------------------------------------------------------------

  private ss3Byte(b: number): void {
    this.state = 'ground';
    const name = {
      0x41: 'up',
      0x42: 'down',
      0x43: 'right',
      0x44: 'left',
      0x48: 'home',
      0x46: 'end',
      0x50: 'f1',
      0x51: 'f2',
      0x52: 'f3',
      0x53: 'f4',
    }[b];
    if (name) this.emit(keyEvent(name));
  }

  // -- bracketed paste --------------------------------------------------------

  private pasteByte(b: number): void {
    this.pasteBytes.push(b);
    if (this.pasteBytes.length >= PASTE_END.length) {
      const tail = Buffer.from(this.pasteBytes.slice(-PASTE_END.length));
      if (tail.equals(PASTE_END)) {
        const content = Buffer.from(this.pasteBytes.slice(0, -PASTE_END.length));
        this.pasteBytes = [];
        this.state = 'ground';
        this.emit({ kind: 'paste', text: content.toString('utf8').replace(/\r\n?/g, '\n') });
      }
    }
  }
}

function modifiersFrom(params: string): { ctrl: boolean; alt: boolean; shift: boolean } {
  const parts = params.split(';');
  return modBits(Number(parts[1] || '1'));
}

function modBits(value: number): { ctrl: boolean; alt: boolean; shift: boolean } {
  const bits = Math.max(0, value - 1);
  return { shift: (bits & 1) !== 0, alt: (bits & 2) !== 0, ctrl: (bits & 4) !== 0 };
}

/** Length of the longest prefix that ends on a complete UTF-8 code point. */
export function utf8SafeLength(buf: Buffer): number {
  let i = buf.length - 1;
  let continuations = 0;
  while (i >= 0 && ((buf[i] as number) & 0xc0) === 0x80) {
    continuations++;
    i--;
  }
  if (i < 0) return 0;
  const lead = buf[i] as number;
  let expected = 0;
  if ((lead & 0x80) === 0) expected = 0;
  else if ((lead & 0xe0) === 0xc0) expected = 1;
  else if ((lead & 0xf0) === 0xe0) expected = 2;
  else if ((lead & 0xf8) === 0xf0) expected = 3;
  return continuations >= expected ? buf.length : i;
}
