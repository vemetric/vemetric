import { Hono } from 'hono';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PublicApiHonoEnv } from '../types';
import { loggingMiddleware } from './logging';

const loggerMock = vi.hoisted(() => ({
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
}));

vi.mock('../utils/api-logger', () => ({
  logger: loggerMock,
}));

function createTestApp(handler: (content: string | undefined) => void) {
  const app = new Hono<PublicApiHonoEnv>();
  app.use('/v1/*', loggingMiddleware);
  app.post('/v1/analytics/query', async (c) => {
    handler(c.get('requestContent'));
    return c.json({ ok: true });
  });
  return app;
}

describe('public API logging middleware', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('captures request content and logs normal requests', async () => {
    const handler = vi.fn();
    const app = createTestApp(handler);

    const res = await app.fetch(
      new Request('http://localhost/v1/analytics/query', {
        method: 'POST',
        body: JSON.stringify({ period: '7d' }),
      }),
    );

    expect(res.status).toBe(200);
    expect(handler).toHaveBeenCalledWith('{"period":"7d"}');
    expect(loggerMock.error).not.toHaveBeenCalled();
    expect(loggerMock.info).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'api.request',
        method: 'POST',
        path: '/v1/analytics/query',
        status: 200,
      }),
    );
  });

  it('returns 499 and skips downstream handlers without logging an error when the client aborts mid-body', async () => {
    const handler = vi.fn();
    const app = createTestApp(handler);
    const stream = new ReadableStream({
      start(controller) {
        controller.error(new DOMException('The connection was closed.', 'AbortError'));
      },
    });

    const res = await app.fetch(
      new Request('http://localhost/v1/analytics/query', {
        method: 'POST',
        body: stream,
        ...({ duplex: 'half' } as Record<string, unknown>),
      }),
    );

    expect(res.status).toBe(499);
    expect(handler).not.toHaveBeenCalled();
    expect(loggerMock.error).not.toHaveBeenCalled();
    expect(loggerMock.info).not.toHaveBeenCalled();
  });

  it('logs an error and continues when reading the cloned body fails with a non-abort error', async () => {
    const handler = vi.fn();
    const app = createTestApp(handler);
    const boom = new Error('unexpected read error');
    const stream = new ReadableStream({
      start(controller) {
        controller.error(boom);
      },
    });

    const res = await app.fetch(
      new Request('http://localhost/v1/analytics/query', {
        method: 'POST',
        body: stream,
        ...({ duplex: 'half' } as Record<string, unknown>),
      }),
    );

    expect(res.status).toBe(200);
    expect(handler).toHaveBeenCalledWith('');
    expect(loggerMock.error).toHaveBeenCalledWith(
      { err: boom },
      'Error while cloning and reading public API req body content',
    );
  });
});
