import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { loggingMiddleware } from './logging';
import type { PublicApiHonoEnv } from '../types';
import { errorHandler } from '../utils/errors';

const loggerMock = vi.hoisted(() => ({
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
}));

vi.mock('../utils/api-logger', () => ({
  logger: loggerMock,
}));

function createTestApp(routeHandler: (c: { req: { json: () => Promise<unknown> } }) => Promise<Response>) {
  const app = new Hono<PublicApiHonoEnv>();
  app.use('/v1/*', loggingMiddleware);
  app.post('/v1/analytics/query', (c) => routeHandler(c));
  app.onError(errorHandler);
  return app;
}

describe('public API logging middleware & error handler', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('logs normal requests without cloning or pre-reading the body', async () => {
    const app = createTestApp(async (c) => {
      const body = await c.req.json();
      return Response.json(body);
    });

    const req = new Request('http://localhost/v1/analytics/query', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ period: '7d' }),
    });
    const cloneSpy = vi.spyOn(req, 'clone');

    const res = await app.fetch(req);

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ period: '7d' });
    expect(cloneSpy).not.toHaveBeenCalled();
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

  it('returns 499 without logging an error when the client aborts mid-body', async () => {
    const app = createTestApp(async (c) => {
      await c.req.json();
      return Response.json({ ok: true });
    });
    const stream = new ReadableStream({
      start(controller) {
        controller.error(new DOMException('The connection was closed.', 'AbortError'));
      },
    });

    const res = await app.fetch(
      new Request('http://localhost/v1/analytics/query', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: stream,
        ...({ duplex: 'half' } as Record<string, unknown>),
      }),
    );

    expect(res.status).toBe(499);
    expect(loggerMock.error).not.toHaveBeenCalled();
    expect(loggerMock.info).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'api.request',
        method: 'POST',
        path: '/v1/analytics/query',
        status: 499,
      }),
    );
  });

  it('returns 499 without logging an error when a 400 validation error occurs on an aborted request', async () => {
    const app = createTestApp(async () => {
      throw new HTTPException(400, { message: 'Malformed JSON in request body' });
    });
    const controller = new AbortController();
    controller.abort();

    const res = await app.fetch(
      new Request('http://localhost/v1/analytics/query', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
        signal: controller.signal,
      }),
    );

    expect(res.status).toBe(499);
    expect(loggerMock.error).not.toHaveBeenCalled();
  });

  it('logs unhandled errors at error level without request body content', async () => {
    const boom = new Error('unexpected failure');
    const app = createTestApp(async () => {
      throw boom;
    });

    const res = await app.fetch(
      new Request('http://localhost/v1/analytics/query', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ secret: 'should-not-be-logged' }),
      }),
    );

    expect(res.status).toBe(500);
    expect(loggerMock.error).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'POST',
        path: '/v1/analytics/query',
        err: boom,
      }),
      'Unhandled public API error',
    );
    expect(loggerMock.error.mock.calls[0]?.[0]).not.toHaveProperty('reqContent');
  });
});
