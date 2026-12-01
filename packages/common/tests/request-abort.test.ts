import { describe, expect, it } from 'vitest';
import { isRequestAbortError } from '../src/request-abort';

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
