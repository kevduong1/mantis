import { afterEach, describe, expect, it } from 'vitest';
import { describeError } from '../src/providers/retry.js';
import { ProviderError } from '../src/providers/types.js';

type Tagged = Error & { cause?: unknown; requestUrl?: string };

function fetchFailure(code: string, url?: string): Tagged {
  const err = new TypeError('fetch failed') as Tagged;
  err.cause = { code };
  if (url) err.requestUrl = url;
  return err;
}

const savedProxy = process.env.HTTPS_PROXY;
afterEach(() => {
  if (savedProxy === undefined) delete process.env.HTTPS_PROXY;
  else process.env.HTTPS_PROXY = savedProxy;
});

describe('describeError', () => {
  it('explains TLS interception for cert verification failures', () => {
    const msg = describeError(
      fetchFailure('SELF_SIGNED_CERT_IN_CHAIN', 'https://openrouter.ai/api/v1/chat/completions'),
    );
    expect(msg).toContain('TLS certificate rejected (SELF_SIGNED_CERT_IN_CHAIN)');
    expect(msg).toContain('https://openrouter.ai/api/v1/chat/completions');
    expect(msg).toContain('NODE_EXTRA_CA_CERTS');
  });

  it('reads cert codes out of AggregateError-style causes', () => {
    const err = new TypeError('fetch failed') as Tagged;
    err.cause = { errors: [{ code: 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY' }] };
    expect(describeError(err)).toContain('TLS certificate rejected (UNABLE_TO_GET_ISSUER_CERT_LOCALLY)');
  });

  it('suggests 127.0.0.1 when localhost refuses the connection', () => {
    const msg = describeError(fetchFailure('ECONNREFUSED', 'http://localhost:1234/v1/chat/completions'));
    expect(msg).toContain('connection refused at http://localhost:1234/v1/chat/completions');
    expect(msg).toContain('127.0.0.1 instead of localhost');
  });

  it('keeps the plain connection-refused hint without a URL', () => {
    const msg = describeError(fetchFailure('ECONNREFUSED'));
    expect(msg).toContain('is your model server running?');
    expect(msg).not.toContain('127.0.0.1 instead');
  });

  it('mentions ignored proxy env vars on network errors', () => {
    process.env.HTTPS_PROXY = 'http://proxy.corp:8080';
    const err = new TypeError('fetch failed') as Tagged;
    err.cause = { code: 'ETIMEDOUT' };
    err.requestUrl = 'https://api.openai.com/v1/chat/completions';
    const msg = describeError(err);
    expect(msg).toContain('HTTPS_PROXY is set');
    expect(msg).toContain('--use-env-proxy');
  });

  it('adds no proxy hint to non-network errors', () => {
    process.env.HTTPS_PROXY = 'http://proxy.corp:8080';
    expect(describeError(new Error('boom'))).not.toContain('HTTPS_PROXY');
  });

  it('passes ProviderError through with its code', () => {
    const err = new ProviderError('rate limited', { status: 429, retryable: true });
    expect(describeError(err)).toContain('rate limited');
  });
});
