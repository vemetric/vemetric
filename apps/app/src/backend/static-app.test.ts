import { describe, expect, it, vi } from 'vitest';
import { setCacheHeaders } from './static-app';

vi.mock('hono/bun', () => ({
  serveStatic: vi.fn(),
}));

const captureHeaders = (pathname: string) => {
  const headers: Record<string, string> = {};
  setCacheHeaders(pathname, {
    header: (name, value) => {
      headers[name] = value;
    },
  });
  return headers;
};

describe('setCacheHeaders', () => {
  it('marks /_app_assets/* and /assets/* as immutable', () => {
    expect(captureHeaders('/_app_assets/index-abc123.js')).toEqual({
      'Cache-Control': 'public, max-age=31536000, immutable',
    });
    expect(captureHeaders('/assets/legacy-abc123.js')).toEqual({
      'Cache-Control': 'public, max-age=31536000, immutable',
    });
    expect(captureHeaders('/workbox-abc123.js')).toEqual({
      'Cache-Control': 'public, max-age=31536000, immutable',
    });
  });

  it('sets no-cache and X-Frame-Options on index HTML', () => {
    expect(captureHeaders('/')).toEqual({
      'Cache-Control': 'no-cache',
      'X-Frame-Options': 'DENY',
    });
    expect(captureHeaders('/index.html')).toEqual({
      'Cache-Control': 'no-cache',
      'X-Frame-Options': 'DENY',
    });
  });

  it('sets no-cache on PWA files and 1h cache on other static files', () => {
    expect(captureHeaders('/sw.js')).toEqual({ 'Cache-Control': 'no-cache' });
    expect(captureHeaders('/flags/us.svg')).toEqual({ 'Cache-Control': 'public, max-age=3600' });
  });
});
