import { linkAbort } from '../engine/cancellation.js';
import { isAbortError, sleep } from '../util/async.js';
import { ProviderError, type ProviderEvent } from './types.js';

export interface StreamRetryOpts {
  maxAttempts?: number;
  baseDelayMs?: number;
  /** Abort the stream when no event arrives for this long (local servers hang). */
  idleTimeoutMs?: number;
  onStatus?: (message: string) => void;
}

class IdleStallError extends Error {
  constructor(ms: number) {
    super(`no data from server for ${Math.round(ms / 1000)}s`);
    this.name = 'IdleStallError';
  }
}

/**
 * Wraps a stream factory with transport retries and an idle-stall watchdog.
 * Retries only when nothing has been emitted yet — a partially consumed stream
 * cannot be replayed safely.
 */
export async function* streamWithRetry(
  make: (signal: AbortSignal) => AsyncIterable<ProviderEvent>,
  parentSignal: AbortSignal,
  opts: StreamRetryOpts = {},
): AsyncGenerator<ProviderEvent> {
  const maxAttempts = opts.maxAttempts ?? 3;
  const baseDelayMs = opts.baseDelayMs ?? 1000;
  const idleTimeoutMs = opts.idleTimeoutMs ?? 120_000;

  for (let attempt = 1; ; attempt++) {
    const { controller, dispose } = linkAbort(parentSignal);
    let emitted = false;
    let idleTimer: NodeJS.Timeout | null = null;
    let stalled = false;

    const resetIdle = () => {
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => {
        stalled = true;
        controller.abort(new IdleStallError(idleTimeoutMs));
      }, idleTimeoutMs);
    };

    try {
      resetIdle();
      for await (const ev of make(controller.signal)) {
        resetIdle();
        emitted = true;
        yield ev;
      }
      return;
    } catch (err) {
      if (parentSignal.aborted) throw err; // user cancellation wins

      const stallErr = stalled ? new IdleStallError(idleTimeoutMs) : null;
      const cause = stallErr ?? err;
      const retryable =
        cause instanceof IdleStallError ||
        (cause instanceof ProviderError && cause.retryable) ||
        isNetworkError(cause);

      if (!emitted && retryable && attempt < maxAttempts) {
        const retryAfter = cause instanceof ProviderError ? cause.retryAfterMs : undefined;
        const delay = retryAfter ?? jitter(baseDelayMs * 2 ** (attempt - 1));
        opts.onStatus?.(
          `request failed (${describeError(cause)}); retrying in ${Math.round(delay / 1000)}s (${attempt}/${maxAttempts - 1})`,
        );
        await sleep(delay, parentSignal);
        continue;
      }
      throw cause;
    } finally {
      if (idleTimer) clearTimeout(idleTimer);
      dispose();
    }
  }
}

function jitter(ms: number): number {
  return Math.round(ms * (0.7 + Math.random() * 0.6));
}

function isNetworkError(err: unknown): boolean {
  if (isAbortError(err)) return false;
  if (!(err instanceof Error)) return false;
  // undici surfaces network failures as TypeError('fetch failed') with a cause.
  return err.name === 'TypeError' || /fetch failed|ECONNREFUSED|ECONNRESET|EPIPE|socket/i.test(err.message);
}

/** OpenSSL verification failures — almost always TLS interception on corporate networks. */
const TLS_CERT_CODES = new Set([
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'UNABLE_TO_GET_ISSUER_CERT',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'CERT_UNTRUSTED',
  'CERT_HAS_EXPIRED',
  'ERR_TLS_CERT_ALTNAME_INVALID',
]);

export function describeError(err: unknown): string {
  if (err instanceof ProviderError) return `${err.code}: ${err.message}`.slice(0, 200);
  if (err instanceof Error) {
    const cause = (err as { cause?: { message?: string; code?: string; errors?: Array<{ code?: string }> } }).cause;
    const code = cause?.code ?? cause?.errors?.[0]?.code;
    // Adapters tag fetch failures with the URL they were hitting.
    const url = (err as { requestUrl?: string }).requestUrl;
    const at = url ? ` at ${url}` : '';
    if (code && TLS_CERT_CODES.has(code)) {
      return (
        `TLS certificate rejected (${code})${at} — this network likely intercepts TLS. ` +
        'mantis loads your system CA store automatically; if the proxy root cert is not in it, ' +
        'set NODE_EXTRA_CA_CERTS=/path/to/proxy-root.pem'
      );
    }
    if (code === 'ECONNREFUSED') {
      const ipv6Hint =
        url && /\/\/localhost[:/]/i.test(url)
          ? ' If the server only listens on IPv4, use 127.0.0.1 instead of localhost.'
          : '';
      return `connection refused${at} — is your model server running? (check the provider baseUrl in ~/.mantis/config.json)${ipv6Hint}`;
    }
    const proxyVar = isNetworkError(err)
      ? ['HTTPS_PROXY', 'HTTP_PROXY', 'https_proxy', 'http_proxy'].find((k) => process.env[k])
      : undefined;
    const proxyHint = proxyVar
      ? ` Note: ${proxyVar} is set, but Node only honors it with --use-env-proxy (mantis enables that automatically when your Node supports it).`
      : '';
    const detail = code ?? cause?.message;
    return (detail ? `${err.message}${at} (${detail})` : `${err.message}${at}`).slice(0, 200) + proxyHint;
  }
  return String(err).slice(0, 200);
}
