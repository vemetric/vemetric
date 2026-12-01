import { beforeEach, describe, expect, it, vi } from 'vitest';
import { app } from '../src/app';
import { logger } from '../src/utils/logger';

const mocks = vi.hoisted(() => ({
  getProjectByToken: vi.fn(),
  trackEvent: vi.fn(),
  handlePageLeave: vi.fn(),
}));

vi.mock('@vemetric/common/geo', () => ({
  EMPTY_GEO_DATA: { countryCode: '', city: '', latitude: null, longitude: null },
  getGeoDataFromIp: vi.fn().mockResolvedValue({ countryCode: 'AT', city: 'Vienna', latitude: null, longitude: null }),
}));
vi.mock('@vemetric/common/request-ip', () => ({
  getClientIp: vi.fn().mockReturnValue('1.2.3.4'),
}));
vi.mock('@vemetric/queues/queue-utils', () => ({ addToQueue: vi.fn(), defaultQueueConnection: {} }));
vi.mock('@vemetric/queues/create-device-queue', () => ({ createDeviceQueue: {}, deviceJobDeduplicationId: vi.fn() }));
vi.mock('@vemetric/queues/event-queue', () => ({ eventQueue: {} }));
vi.mock('@vemetric/queues/session-queue', () => ({ sessionQueue: {} }));
vi.mock('@vemetric/queues/update-user-queue', () => ({
  updateUserDataModel: { optional: () => ({}) },
  updateUserQueue: {},
}));
vi.mock('database', () => ({ generateUserId: vi.fn(() => BigInt(1)) }));
vi.mock('../src/utils/bots', () => ({ isBot: vi.fn().mockReturnValue(false) }));
vi.mock('../src/utils/cookie', () => ({
  deleteLegacyUserIdCookie: vi.fn(),
  deleteUserIdCookie: vi.fn(),
  setUserIdCookie: vi.fn(),
}));
vi.mock('../src/utils/project', () => ({ getProjectByToken: mocks.getProjectByToken }));
vi.mock('../src/utils/page-leave', () => ({ handlePageLeave: mocks.handlePageLeave }));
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
    mocks.getProjectByToken.mockResolvedValue({ id: '42', domain: 'example.com', token: 'test-token' });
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
});
