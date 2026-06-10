/**
 * Raw key decoder echo tool: press keys, see the decoded events and raw bytes.
 * Useful when debugging an unfamiliar terminal emulator. Ctrl+C exits.
 */
import { KeyDecoder } from '../src/tui/term/keys.js';
import { BRACKETED_PASTE_OFF, BRACKETED_PASTE_ON } from '../src/tui/term/ansi.js';

const decoder = new KeyDecoder((ev) => {
  if (ev.kind === 'key' && ev.name === 'c' && ev.ctrl) {
    process.stdout.write(BRACKETED_PASTE_OFF);
    if (process.stdin.isTTY) process.stdin.setRawMode(false);
    process.exit(0);
  }
  console.log(JSON.stringify(ev));
});

if (process.stdin.isTTY) process.stdin.setRawMode(true);
process.stdout.write(BRACKETED_PASTE_ON);
console.log('keyprobe: press keys (ctrl+c to exit)\r');
process.stdin.on('data', (chunk: Buffer) => {
  console.log(`  raw: ${JSON.stringify(chunk.toString('latin1'))}\r`);
  decoder.feed(chunk);
});
