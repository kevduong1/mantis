/**
 * Incremental Server-Sent-Events parser. Chunk-boundary safe: bytes may split
 * anywhere (mid-line, mid-UTF-8-codepoint). Handles LF and CRLF, comment
 * lines, multi-line data fields, and event names.
 */
export interface SSEEvent {
  event: string;
  data: string;
}

export async function* parseSSE(stream: AsyncIterable<Uint8Array>): AsyncGenerator<SSEEvent> {
  const decoder = new TextDecoder('utf-8');
  let buf = '';
  let eventName = '';
  let dataLines: string[] = [];

  function takeEvent(): SSEEvent | null {
    if (dataLines.length === 0) {
      eventName = '';
      return null;
    }
    const ev: SSEEvent = { event: eventName || 'message', data: dataLines.join('\n') };
    eventName = '';
    dataLines = [];
    return ev;
  }

  function processLine(rawLine: string): SSEEvent | null {
    let line = rawLine;
    if (line.endsWith('\r')) line = line.slice(0, -1);
    if (line === '') return takeEvent();
    if (line.startsWith(':')) return null; // comment / keep-alive

    const colon = line.indexOf(':');
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? '' : line.slice(colon + 1);
    if (value.startsWith(' ')) value = value.slice(1);

    if (field === 'event') eventName = value;
    else if (field === 'data') dataLines.push(value);
    // id/retry fields are ignored
    return null;
  }

  for await (const chunk of stream) {
    buf += decoder.decode(chunk, { stream: true });
    let idx: number;
    while ((idx = buf.indexOf('\n')) !== -1) {
      const line = buf.slice(0, idx);
      buf = buf.slice(idx + 1);
      const ev = processLine(line);
      if (ev) yield ev;
    }
  }

  // Flush any decoder remainder and trailing un-newlined line.
  buf += decoder.decode();
  if (buf.length > 0) {
    const ev = processLine(buf);
    if (ev) yield ev;
  }
  const last = takeEvent();
  if (last) yield last;
}
