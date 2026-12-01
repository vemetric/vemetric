import { describe, expect, it } from 'vitest';
import { isRequestAbortError, readClonedRequestBody } from '../src/request-body';

describe('isRequestAbortError', () => {
  it('matches DOMException and Error instances named AbortError', () => {
    expect(isRequestAbortError(new DOMException('The connection was closed.', 'AbortError'))).toBe(true);
    const err = new Error('aborted');
    err.name = 'AbortError';
    expect(isRequestAbortError(err)).toBe(true);
  });

  it('returns false for other errors and non-objects', () => {
    expect(isRequestAbortError(new Error('boom'))).toBe(false);
    expect(isRequestAbortError(new TypeError('bad type'))).toBe(false);
    expect(isRequestAbortError(null)).toBe(false);
    expect(isRequestAbortError('AbortError')).toBe(false);
  });
});

describe('readClonedRequestBody', () => {
  it('reads body content without consuming the original request', async () => {
    const req = new Request('http://localhost/e', {
      method: 'POST',
      body: JSON.stringify({ name: 'Signup' }),
    });

    const result = await readClonedRequestBody(req);

    expect(result).toEqual({
      status: 'ok',
      content: '{"name":"Signup"}',
      url: 'http://localhost/e',
    });
    expect(await req.json()).toEqual({ name: 'Signup' });
  });

  it('returns empty content for requests without a body', async () => {
    const req = new Request('http://localhost/up', { method: 'GET' });

    const result = await readClonedRequestBody(req);

    expect(result).toEqual({
      status: 'ok',
      content: '',
      url: 'http://localhost/up',
    });
  });

  it('returns aborted when the request signal is already aborted', async () => {
    const controller = new AbortController();
    controller.abort();
    const req = new Request('http://localhost/e', {
      method: 'POST',
      body: '{"a":1}',
      signal: controller.signal,
    });

    const result = await readClonedRequestBody(req);

    expect(result).toEqual({ status: 'aborted' });
  });

  it('returns aborted when the cloned body stream fails with AbortError', async () => {
    const stream = new ReadableStream({
      start(controller) {
        controller.error(new DOMException('The connection was closed.', 'AbortError'));
      },
    });
    const req = new Request('http://localhost/e', {
      method: 'POST',
      body: stream,
      // Required by Node/undici for ReadableStream request bodies.
      ...({ duplex: 'half' } as Record<string, unknown>),
    });

    const result = await readClonedRequestBody(req);

    expect(result).toEqual({ status: 'aborted' });
  });

  it('returns error for non-abort stream failures', async () => {
    const boom = new Error('unexpected stream failure');
    const stream = new ReadableStream({
      start(controller) {
        controller.error(boom);
      },
    });
    const req = new Request('http://localhost/e', {
      method: 'POST',
      body: stream,
      ...({ duplex: 'half' } as Record<string, unknown>),
    });

    const result = await readClonedRequestBody(req);

    expect(result).toEqual({
      status: 'error',
      err: boom,
      url: 'http://localhost/e',
    });
  });
});
