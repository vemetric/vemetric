import { HTTPException } from 'hono/http-exception';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { app } from '../src/app';
import { logger } from '../src/utils/logger';
import { MAX_USER_IDENTIFIER_LENGTH } from '../src/utils/validation';

const mocks = vi.hoisted(() => ({
  addToQueue: vi.fn(),
  getProjectByToken: vi.fn(),
  getHashedUserId: vi.fn(),
  getUserIdFromRequest: vi.fn(),
  hasActiveSession: vi.fn(),
  getSessionId: vi.fn(),
  identifyUser: vi.fn(),
  trackEvent: vi.fn(),
  handlePageLeave: vi.fn(),
}));

vi.mock('bullmq', () => ({
  Queue: vi.fn(),
}));
vi.mock('@vemetric/common/geo', () => ({
  EMPTY_GEO_DATA: { countryCode: '', city: '', latitude: null, longitude: null },
  getGeoDataFromIp: vi.fn().mockResolvedValue({ countryCode: 'AT', city: 'Vienna', latitude: null, longitude: null }),
}));
vi.mock('@vemetric/common/request-ip', () => ({
  getClientIp: vi.fn().mockReturnValue('1.2.3.4'),
}));
vi.mock('@vemetric/queues/queue-utils', () => ({ addToQueue: mocks.addToQueue, defaultQueueConnection: {} }));
vi.mock('@vemetric/queues/create-device-queue', () => ({ createDeviceQueue: {}, deviceJobDeduplicationId: vi.fn() }));
vi.mock('@vemetric/queues/event-queue', () => ({ eventQueue: {} }));
vi.mock('@vemetric/queues/session-queue', () => ({ sessionQueue: {} }));
vi.mock('database', () => ({ generateUserId: vi.fn(() => BigInt(1)) }));
vi.mock('../src/utils/bots', () => ({ isBot: vi.fn().mockReturnValue(false) }));
vi.mock('../src/utils/cookie', () => ({
  deleteLegacyUserIdCookie: vi.fn(),
  deleteUserIdCookie: vi.fn(),
  setUserIdCookie: vi.fn(),
}));
vi.mock('../src/utils/project', () => ({ getProjectByToken: mocks.getProjectByToken }));
vi.mock('../src/utils/page-leave', () => ({ handlePageLeave: mocks.handlePageLeave }));
vi.mock('../src/utils/request', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    getHashedUserId: mocks.getHashedUserId,
    getUserIdFromRequest: mocks.getUserIdFromRequest,
  };
});
vi.mock('../src/utils/session', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    hasActiveSession: mocks.hasActiveSession,
    getSessionId: mocks.getSessionId,
  };
});
vi.mock('../src/utils/user', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    identifyUser: mocks.identifyUser,
  };
});
vi.mock('../src/utils/event', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    trackEvent: mocks.trackEvent,
  };
});

describe('hub beacon endpoints', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.addToQueue.mockResolvedValue(undefined);
    mocks.getProjectByToken.mockResolvedValue({ id: '42', domain: 'example.com', token: 'test-token' });
    mocks.getHashedUserId.mockResolvedValue(BigInt(10));
    mocks.getUserIdFromRequest.mockResolvedValue(BigInt(20));
    mocks.hasActiveSession.mockResolvedValue(true);
    mocks.getSessionId.mockResolvedValue(null);
    mocks.identifyUser.mockResolvedValue(BigInt(20));
    mocks.trackEvent.mockResolvedValue(undefined);
    mocks.handlePageLeave.mockImplementation((c) => c.text('', 200));
  });

  it('accepts text/plain JSON beacons on POST /e without requiring application/json', async () => {
    const res = await app.fetch(
      new Request('http://localhost/e', {
        method: 'POST',
        headers: {
          'Content-Type': 'text/plain;charset=UTF-8',
          Origin: 'https://example.com',
        },
        body: JSON.stringify({
          Token: 'test-token',
          'Allow-Cookies': 'false',
          name: '$$outboundLink',
          url: 'https://example.com/pricing',
          customData: { href: 'https://external.example/docs' },
        }),
      }),
    );

    expect(res.status).toBe(200);
    expect(res.headers.get('access-control-allow-origin')).toBe('https://example.com');
    expect(res.headers.get('access-control-allow-credentials')).toBe('true');
    expect(mocks.trackEvent).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        name: '$$outboundLink',
        url: 'https://example.com/pricing',
        customData: { href: 'https://external.example/docs' },
      }),
    );
  });

  it('continues to accept application/json requests on POST /e', async () => {
    const res = await app.fetch(
      new Request('http://localhost/e', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Token: 'test-token',
        },
        body: JSON.stringify({
          name: 'SignedUp',
          url: 'https://example.com/signup',
        }),
      }),
    );

    expect(res.status).toBe(200);
    expect(mocks.trackEvent).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ name: 'SignedUp', url: 'https://example.com/signup' }),
    );
  });

  it('rejects malformed or invalid JSON payloads on POST /e with 400', async () => {
    const malformed = await app.fetch(
      new Request('http://localhost/e', {
        method: 'POST',
        headers: {
          'Content-Type': 'text/plain;charset=UTF-8',
          Token: 'test-token',
        },
        body: '{not-json',
      }),
    );
    expect(malformed.status).toBe(400);

    const invalid = await app.fetch(
      new Request('http://localhost/e', {
        method: 'POST',
        headers: {
          'Content-Type': 'text/plain;charset=UTF-8',
          Token: 'test-token',
        },
        body: JSON.stringify({ Token: 'test-token' }),
      }),
    );
    expect(invalid.status).toBe(400);
    expect(mocks.trackEvent).not.toHaveBeenCalled();
  });

  it('accepts text/plain JSON beacons on POST /l', async () => {
    const res = await app.fetch(
      new Request('http://localhost/l', {
        method: 'POST',
        headers: {
          'Content-Type': 'text/plain;charset=UTF-8',
          Origin: 'https://example.com',
        },
        body: JSON.stringify({
          Token: 'test-token',
          'Allow-Cookies': 'false',
          url: 'https://example.com/docs',
        }),
      }),
    );

    expect(res.status).toBe(200);
    expect(mocks.handlePageLeave).toHaveBeenCalledTimes(1);
    expect(mocks.getProjectByToken).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ Token: 'test-token' }),
    );
  });

  it('returns 400 without logging an error when the client disconnects while sending the body', async () => {
    const errorSpy = vi.spyOn(logger, 'error').mockImplementation(() => undefined as never);
    try {
      const stream = new ReadableStream({
        start(controller) {
          controller.error(new DOMException('The connection was closed.', 'AbortError'));
        },
      });

      const res = await app.fetch(
        new Request('http://localhost/e', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Token: 'test-token',
          },
          body: stream,
          ...({ duplex: 'half' } as Record<string, unknown>),
        }),
      );

      expect(res.status).toBe(400);
      expect(mocks.trackEvent).not.toHaveBeenCalled();
      expect(errorSpy).not.toHaveBeenCalled();
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('accepts null optional fields on POST /i and normalizes them to undefined', async () => {
    const res = await app.fetch(
      new Request('http://localhost/i', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Token: 'test-token',
        },
        body: JSON.stringify({
          identifier: 'user-1',
          displayName: null,
          avatarUrl: null,
          data: { set: { plan: 'pro' }, setOnce: null, unset: null },
        }),
      }),
    );

    expect(res.status).toBe(200);
    expect(mocks.identifyUser).toHaveBeenCalledWith(
      expect.anything(),
      {
        identifier: 'user-1',
        displayName: undefined,
        avatarUrl: undefined,
        data: { set: { plan: 'pro' }, setOnce: undefined, unset: undefined },
      },
      BigInt(42),
      BigInt(20),
      null,
    );
  });

  it('accepts data: null on POST /i while still rejecting invalid field types', async () => {
    const valid = await app.fetch(
      new Request('http://localhost/i', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Token: 'test-token',
        },
        body: JSON.stringify({
          identifier: 'user-2',
          displayName: 'Leo',
          avatarUrl: null,
          data: null,
        }),
      }),
    );
    expect(valid.status).toBe(200);
    expect(mocks.identifyUser).toHaveBeenCalledWith(
      expect.anything(),
      {
        identifier: 'user-2',
        displayName: 'Leo',
        avatarUrl: undefined,
        data: undefined,
      },
      BigInt(42),
      BigInt(20),
      null,
    );

    const invalidType = await app.fetch(
      new Request('http://localhost/i', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Token: 'test-token',
        },
        body: JSON.stringify({
          identifier: 'user-2',
          avatarUrl: 123,
        }),
      }),
    );
    expect(invalidType.status).toBe(400);

    const nullIdentifier = await app.fetch(
      new Request('http://localhost/i', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Token: 'test-token',
        },
        body: JSON.stringify({
          identifier: null,
        }),
      }),
    );
    expect(nullIdentifier.status).toBe(400);
  });

  it('accepts null optional fields on POST /u and preserves empty string avatarUrl', async () => {
    const withNulls = await app.fetch(
      new Request('http://localhost/u', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Token: 'test-token',
        },
        body: JSON.stringify({
          displayName: null,
          avatarUrl: null,
          data: { set: { plan: 'pro' }, setOnce: null, unset: null },
        }),
      }),
    );

    expect(withNulls.status).toBe(200);
    expect(mocks.addToQueue).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        projectId: '42',
        userId: '20',
        displayName: undefined,
        avatarUrl: undefined,
        data: { set: { plan: 'pro' }, setOnce: undefined, unset: undefined },
      }),
      { delay: 2000 },
    );

    mocks.addToQueue.mockClear();

    const clearAvatar = await app.fetch(
      new Request('http://localhost/u', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Token: 'test-token',
        },
        body: JSON.stringify({
          avatarUrl: '',
        }),
      }),
    );

    expect(clearAvatar.status).toBe(200);
    expect(mocks.addToQueue).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        avatarUrl: '',
      }),
      { delay: 2000 },
    );
  });

  it('accepts null optional fields on POST /e and still requires url for $$pageView', async () => {
    const customEvent = await app.fetch(
      new Request('http://localhost/e', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Token: 'test-token',
        },
        body: JSON.stringify({
          name: 'SignedUp',
          url: null,
          contextId: null,
          identifier: null,
          displayName: null,
          customData: null,
          userData: null,
        }),
      }),
    );

    expect(customEvent.status).toBe(200);
    expect(mocks.trackEvent).toHaveBeenCalledWith(expect.anything(), {
      name: 'SignedUp',
      url: undefined,
      contextId: undefined,
      identifier: undefined,
      displayName: undefined,
      customData: undefined,
      userData: undefined,
    });

    mocks.trackEvent.mockClear();

    const pageViewWithNullUrl = await app.fetch(
      new Request('http://localhost/e', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Token: 'test-token',
        },
        body: JSON.stringify({
          name: '$$pageView',
          url: null,
        }),
      }),
    );

    expect(pageViewWithNullUrl.status).toBe(400);
    expect(mocks.trackEvent).not.toHaveBeenCalled();
  });

  it.each([
    ['NUL byte', '{"identifier":"a\\u0000b"}'],
    ['lone high surrogate', '{"identifier":"a\\uD800b"}'],
    ['lone low surrogate', '{"identifier":"a\\uDC00b"}'],
    ['oversized identifier', JSON.stringify({ identifier: 'a'.repeat(MAX_USER_IDENTIFIER_LENGTH + 1) })],
  ])('rejects POST /i with %s as 400 without logging an error', async (_label, body) => {
    const errorSpy = vi.spyOn(logger, 'error').mockImplementation(() => undefined as never);
    try {
      const res = await app.fetch(
        new Request('http://localhost/i', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Token: 'test-token',
          },
          body,
        }),
      );

      expect(res.status).toBe(400);
      expect(mocks.identifyUser).not.toHaveBeenCalled();
      expect(errorSpy).not.toHaveBeenCalled();
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('does not log an error on POST /i when getUserIdFromRequest throws a 400 HTTPException', async () => {
    mocks.getUserIdFromRequest.mockRejectedValueOnce(new HTTPException(400, { message: 'Invalid!' }));
    const errorSpy = vi.spyOn(logger, 'error').mockImplementation(() => undefined as never);
    try {
      const res = await app.fetch(
        new Request('http://localhost/i', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Token: 'test-token',
          },
          body: JSON.stringify({ identifier: 'valid-user' }),
        }),
      );

      expect(res.status).toBe(400);
      expect(mocks.identifyUser).not.toHaveBeenCalled();
      expect(errorSpy).not.toHaveBeenCalled();
    } finally {
      errorSpy.mockRestore();
    }
  });

  it.each([
    ['NUL byte', '{"name":"Click","identifier":"a\\u0000b"}'],
    ['lone high surrogate', '{"name":"Click","identifier":"a\\uD800b"}'],
    ['lone low surrogate', '{"name":"Click","identifier":"a\\uDC00b"}'],
    ['oversized identifier', JSON.stringify({ name: 'Click', identifier: 'a'.repeat(MAX_USER_IDENTIFIER_LENGTH + 1) })],
  ])('rejects POST /e with %s identifier as 400 without tracking', async (_label, body) => {
    const res = await app.fetch(
      new Request('http://localhost/e', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Token: 'test-token',
        },
        body,
      }),
    );

    expect(res.status).toBe(400);
    expect(mocks.trackEvent).not.toHaveBeenCalled();
  });

  it('accepts valid emoji and max-length identifiers on POST /i and empty identifier on POST /e', async () => {
    const maxIdentifier = 'a'.repeat(MAX_USER_IDENTIFIER_LENGTH);
    const identifyMax = await app.fetch(
      new Request('http://localhost/i', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Token: 'test-token',
        },
        body: JSON.stringify({ identifier: maxIdentifier }),
      }),
    );
    expect(identifyMax.status).toBe(200);

    const identifyEmoji = await app.fetch(
      new Request('http://localhost/i', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Token: 'test-token',
        },
        body: JSON.stringify({ identifier: 'user-🚀' }),
      }),
    );
    expect(identifyEmoji.status).toBe(200);

    const eventWithEmptyIdentifier = await app.fetch(
      new Request('http://localhost/e', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Token: 'test-token',
        },
        body: JSON.stringify({ name: 'Click', identifier: '' }),
      }),
    );
    expect(eventWithEmptyIdentifier.status).toBe(200);
  });
});
