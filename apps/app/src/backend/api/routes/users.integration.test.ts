import type { Mock } from 'vitest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPublicApi } from '../index';
import {
  createIsolatedAnalyticsSeedContext,
  resetAnalyticsFixtureData,
  seedAnalyticsFixtureData,
  type IsolatedAnalyticsSeedContext,
} from './analytics.integration.seeding';

const { findByKeyHashMock, getRedisClientMock } = vi.hoisted(() => ({
  findByKeyHashMock: vi.fn(),
  getRedisClientMock: vi.fn(),
}));

vi.mock('database', () => ({
  dbApiKey: {
    findByKeyHash: findByKeyHashMock,
  },
}));

vi.mock('../../utils/redis', () => ({
  getRedisClient: getRedisClientMock,
}));

async function postUsersQuery(
  body: unknown,
  headers: {
    Authorization: string;
    'Content-Type': 'application/json';
  },
) {
  const app = createPublicApi();

  return app.request('/v1/users', {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });
}

async function getSingleUser(
  query: Record<string, string>,
  headers: {
    Authorization: string;
    'Content-Type': 'application/json';
  },
) {
  const app = createPublicApi();
  const search = new URLSearchParams(query);

  return app.request(`/v1/users/single?${search.toString()}`, {
    method: 'GET',
    headers,
  });
}

async function postUserEvents(
  query: Record<string, string>,
  body: unknown,
  headers: {
    Authorization: string;
    'Content-Type': 'application/json';
  },
) {
  const app = createPublicApi();
  const search = new URLSearchParams(query);

  return app.request(`/v1/users/events?${search.toString()}`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });
}

async function postUserSessions(
  query: Record<string, string>,
  body: unknown,
  headers: {
    Authorization: string;
    'Content-Type': 'application/json';
  },
) {
  const app = createPublicApi();
  const search = new URLSearchParams(query);

  return app.request(`/v1/users/sessions?${search.toString()}`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });
}

/** The first visits stored on the seeded user rows (see analytics.integration.seeding.ts). */
const firstVisit = (
  firstSeenAt: string,
  visit: [
    referrer: string | null,
    referrerUrl: string,
    referrerType: string,
    utm: [string, string, string, string, string],
  ],
) => {
  const [referrer, referrerUrl, referrerType, [utmSource, utmMedium, utmCampaign, utmContent, utmTerm]] = visit;
  return {
    firstSeenAt,
    firstVisit: {
      referrer,
      referrerUrl,
      referrerType,
      origin: 'https://example.com',
      path: '/',
      utmSource,
      utmMedium,
      utmCampaign,
      utmContent,
      utmTerm,
    },
  };
};

const FIRST_VISITS: Record<string, ReturnType<typeof firstVisit>> = {
  '1': firstVisit('2026-01-18T09:00:00Z', [
    'Google',
    'https://google.com',
    'search',
    ['google', 'cpc', 'winter_launch', 'hero_cta', 'analytics'],
  ]),
  '2': firstVisit('2026-01-18T10:00:00Z', [
    null,
    'https://news.ycombinator.com',
    'social',
    ['hn', 'social', 'winter_launch', 'text_link', 'opensource'],
  ]),
  '3': firstVisit('2026-01-19T09:00:00Z', [
    'Newsletter',
    'https://newsletter.example.com',
    'email',
    ['newsletter', 'email', 'jan_push', 'button', 'metrics'],
  ]),
  '4': firstVisit('2026-01-19T11:00:00Z', [
    'Bing',
    'https://bing.com',
    'search',
    ['bing', 'cpc', 'jan_push', 'ad_1', 'privacy'],
  ]),
};

/** Anonymous users have no user row, so Vemetric doesn't know their first visit. */
const NO_FIRST_VISIT = { firstSeenAt: null, firstVisit: null };

describe('POST /api/v1/users (integration, seeded fixtures)', () => {
  const findByKeyHash = findByKeyHashMock as Mock;
  const getRedisClient = getRedisClientMock as Mock;
  let isolated: IsolatedAnalyticsSeedContext;

  beforeAll(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-01-19T11:22:00.000Z'));

    isolated = createIsolatedAnalyticsSeedContext({
      projectId: '9000000000000002',
      keySeed: 2,
      projectName: 'Users Integration Test Project',
      projectDomain: 'users-integration-test.example.com',
    });
    await resetAnalyticsFixtureData(isolated);
    await seedAnalyticsFixtureData(isolated);
  });

  afterAll(() => {
    vi.useRealTimers();
  });

  beforeEach(() => {
    findByKeyHash.mockReset();
    getRedisClient.mockReset();

    findByKeyHash.mockResolvedValue(isolated.apiKeyRecord);
    getRedisClient.mockResolvedValue({
      eval: vi.fn().mockResolvedValue([1, 60]),
    });
  });

  it('returns compact user rows with explicit dateRange and default sorting', async () => {
    const response = await postUsersQuery(
      {
        dateRange: ['2026-01-18T00:00:00Z', '2026-01-19T23:59:59Z'],
      },
      isolated.authHeaders,
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      period: {
        from: '2026-01-18T00:00:00Z',
        to: '2026-01-19T23:59:59Z',
      },
      pagination: {
        limit: 100,
        offset: 0,
        returned: 4,
      },
      users: [
        {
          id: '4',
          ...FIRST_VISITS['4'],
          identifier: 'user-4',
          displayName: 'Charlie',
          country: 'DE',
          city: 'Berlin',
          lastSeenAt: '2026-01-19T11:25:00Z',
          isOnline: false,
          lastEventFiredAt: null,
          avatarUrl: null,
          data: {},
          anonymous: false,
        },
        {
          id: '3',
          ...FIRST_VISITS['3'],
          identifier: 'user-3',
          displayName: 'Bravo',
          country: 'US',
          city: 'San Francisco',
          lastSeenAt: '2026-01-19T09:20:00Z',
          isOnline: false,
          lastEventFiredAt: null,
          avatarUrl: null,
          data: { plan: 'starter' },
          anonymous: false,
        },
        {
          id: '2',
          ...FIRST_VISITS['2'],
          identifier: 'user-2',
          displayName: 'Echo',
          country: 'US',
          city: null,
          lastSeenAt: '2026-01-18T10:15:00Z',
          isOnline: false,
          lastEventFiredAt: null,
          avatarUrl: null,
          data: {},
          anonymous: false,
        },
        {
          id: '1',
          ...FIRST_VISITS['1'],
          identifier: 'user-1',
          displayName: 'Zulu',
          country: 'US',
          city: 'New York',
          lastSeenAt: '2026-01-18T09:05:00Z',
          isOnline: false,
          lastEventFiredAt: null,
          avatarUrl: null,
          data: { plan: 'pro', company: 'Acme Inc' },
          anonymous: false,
        },
      ],
    });
  });

  it('does not let session endedAt exceed an explicit endDate in lastSeenAt', async () => {
    const response = await postUsersQuery(
      {
        dateRange: ['2026-01-19T11:00:00Z', '2026-01-19T11:22:00Z'],
      },
      isolated.authHeaders,
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      users: [
        {
          id: '4',
          lastSeenAt: '2026-01-19T11:20:00Z',
          isOnline: false,
        },
      ],
    });
  });

  it('supports sorting by displayName', async () => {
    const response = await postUsersQuery(
      {
        dateRange: ['2026-01-18T00:00:00Z', '2026-01-19T23:59:59Z'],
        orderBy: [['displayName', 'asc']],
      },
      isolated.authHeaders,
    );

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.users.map((user: { displayName: string | null }) => user.displayName)).toEqual([
      'Bravo',
      'Charlie',
      'Echo',
      'Zulu',
    ]);
    expect(body.users.map((user: { id: string }) => user.id)).toEqual(['3', '4', '2', '1']);
    expect(body.users.every((user: { lastEventFiredAt: string | null }) => user.lastEventFiredAt === null)).toBe(true);
  });

  it('supports sorting by last time a user fired a specific event', async () => {
    const response = await postUsersQuery(
      {
        dateRange: ['2026-01-18T00:00:00Z', '2026-01-19T23:59:59Z'],
        orderBy: [
          [
            'lastEventFired',
            'desc',
            {
              name: {
                operator: 'eq',
                value: 'signup',
              },
            },
          ],
        ],
      },
      isolated.authHeaders,
    );

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.users.map((user: { id: string }) => user.id).slice(0, 2)).toEqual(['3', '1']);
    expect(
      body.users.map((user: { id: string; lastSeenAt: string | null; lastEventFiredAt: string | null }) => ({
        id: user.id,
        lastSeenAt: user.lastSeenAt,
        lastEventFiredAt: user.lastEventFiredAt,
      })),
    ).toEqual([
      {
        id: '3',
        lastSeenAt: '2026-01-19T09:20:00Z',
        lastEventFiredAt: '2026-01-19T09:15:00Z',
      },
      {
        id: '1',
        lastSeenAt: '2026-01-18T09:05:00Z',
        lastEventFiredAt: '2026-01-18T09:02:00Z',
      },
      {
        id: '2',
        lastSeenAt: '2026-01-18T10:15:00Z',
        lastEventFiredAt: null,
      },
      {
        id: '4',
        lastSeenAt: '2026-01-19T11:25:00Z',
        lastEventFiredAt: null,
      },
    ]);
  });

  it('supports sorting by last time a user fired a specific event with properties', async () => {
    const response = await postUsersQuery(
      {
        dateRange: ['2026-01-18T00:00:00Z', '2026-01-19T23:59:59Z'],
        orderBy: [
          [
            'lastEventFired',
            'desc',
            {
              name: {
                operator: 'eq',
                value: 'signup',
              },
              properties: [
                {
                  property: 'plan',
                  operator: 'eq',
                  value: 'pro',
                },
              ],
            },
          ],
        ],
      },
      isolated.authHeaders,
    );

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(
      body.users.map((user: { id: string; lastEventFiredAt: string | null }) => ({
        id: user.id,
        lastEventFiredAt: user.lastEventFiredAt,
      })),
    ).toEqual([
      { id: '3', lastEventFiredAt: '2026-01-19T09:15:00Z' },
      { id: '1', lastEventFiredAt: '2026-01-18T09:02:00Z' },
      { id: '2', lastEventFiredAt: null },
      { id: '4', lastEventFiredAt: null },
    ]);
  });

  it('scopes lastEventFired sorting and timestamp to the requested dateRange', async () => {
    const response = await postUsersQuery(
      {
        dateRange: ['2026-01-19T00:00:00Z', '2026-01-19T23:59:59Z'],
        orderBy: [
          [
            'lastEventFired',
            'desc',
            {
              name: {
                operator: 'eq',
                value: 'signup',
              },
            },
          ],
        ],
      },
      isolated.authHeaders,
    );

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(
      body.users.map((user: { id: string; lastEventFiredAt: string | null }) => ({
        id: user.id,
        lastEventFiredAt: user.lastEventFiredAt,
      })),
    ).toEqual([
      { id: '3', lastEventFiredAt: '2026-01-19T09:15:00Z' },
      { id: '4', lastEventFiredAt: null },
    ]);
  });

  it.each([
    ['part of the display name, case-insensitively', 'RAV', ['3']],
    ['part of the identifier', 'user-4', ['4']],
    ['what several identifiers share, in the usual order', 'user-', ['4', '3', '2', '1']],
    ['nothing', 'nobody', []],
    ['LIKE wildcards literally', '%', []],
  ])('searches users by %s', async (_, search, expectedIds) => {
    const response = await postUsersQuery(
      {
        dateRange: ['2026-01-18T00:00:00Z', '2026-01-19T23:59:59Z'],
        search,
      },
      isolated.authHeaders,
    );

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.users.map((user: { id: string }) => user.id)).toEqual(expectedIds);
  });

  it('supports limit and offset pagination', async () => {
    const response = await postUsersQuery(
      {
        dateRange: ['2026-01-18T00:00:00Z', '2026-01-19T23:59:59Z'],
        limit: 2,
        offset: 1,
      },
      isolated.authHeaders,
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      pagination: {
        limit: 2,
        offset: 1,
        returned: 2,
      },
      users: [{ id: '3' }, { id: '2' }],
    });
  });

  it('applies event filters to the user list', async () => {
    const response = await postUsersQuery(
      {
        dateRange: ['2026-01-18T00:00:00Z', '2026-01-19T23:59:59Z'],
        filters: [
          {
            type: 'event',
            name: {
              operator: 'eq',
              value: 'signup',
            },
          },
        ],
      },
      isolated.authHeaders,
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      pagination: {
        returned: 2,
      },
      users: [{ id: '3' }, { id: '1' }],
    });
  });

  it('returns VALIDATION_ERROR when dateRange is omitted', async () => {
    const response = await postUsersQuery({}, isolated.authHeaders);

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({
      error: {
        code: 'VALIDATION_ERROR',
        message: 'Invalid request parameters',
        details: [
          {
            field: 'dateRange',
            message: 'Invalid input',
          },
        ],
      },
    });
  });

  it('returns anonymous users with normalized fields when included in the period', async () => {
    const response = await postUsersQuery({ dateRange: '30days' }, isolated.authHeaders);

    expect(response.status).toBe(200);
    const body = await response.json();
    const anonymousUser = body.users.find((user: { id: string }) => user.id === '5');

    expect(anonymousUser).toEqual({
      id: '5',
      ...NO_FIRST_VISIT,
      identifier: null,
      displayName: null,
      country: 'DE',
      city: 'Berlin',
      lastSeenAt: '2025-12-25T08:03:00Z',
      isOnline: false,
      lastEventFiredAt: null,
      avatarUrl: null,
      data: {},
      anonymous: true,
    });
  });

  it('supports filtering anonymous users via user filter', async () => {
    const response = await postUsersQuery(
      {
        dateRange: '30days',
        filters: [{ type: 'user', anonymous: true }],
      },
      isolated.authHeaders,
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      pagination: {
        returned: 1,
      },
      users: [
        {
          id: '5',
          anonymous: true,
          identifier: null,
          displayName: null,
          lastEventFiredAt: null,
          data: {},
        },
      ],
    });
  });

  it('returns a single user by id', async () => {
    const response = await getSingleUser({ id: '3' }, isolated.authHeaders);

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      user: {
        id: '3',
        ...FIRST_VISITS['3'],
        identifier: 'user-3',
        displayName: 'Bravo',
        country: 'US',
        city: 'San Francisco',
        lastSeenAt: '2026-01-19T09:20:00Z',
        isOnline: false,
        avatarUrl: null,
        data: { plan: 'starter' },
        anonymous: false,
      },
    });
  });

  it('returns a single user by identifier', async () => {
    const response = await getSingleUser({ identifier: 'user-1' }, isolated.authHeaders);

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      user: {
        id: '1',
        ...FIRST_VISITS['1'],
        identifier: 'user-1',
        displayName: 'Zulu',
        country: 'US',
        city: 'New York',
        lastSeenAt: '2026-01-18T09:05:00Z',
        isOnline: false,
        avatarUrl: null,
        data: { plan: 'pro', company: 'Acme Inc' },
        anonymous: false,
      },
    });
  });

  it('returns 404 when user is not found', async () => {
    const response = await getSingleUser({ identifier: 'does-not-exist@example.com' }, isolated.authHeaders);

    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toEqual({
      error: {
        code: 'USER_NOT_FOUND',
        message: 'User not found',
      },
    });
  });

  it('returns single anonymous user data from latest event when requested by id', async () => {
    const response = await getSingleUser({ id: '5' }, isolated.authHeaders);

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      user: {
        id: '5',
        ...NO_FIRST_VISIT,
        identifier: null,
        displayName: null,
        country: 'DE',
        city: 'Berlin',
        lastSeenAt: '2025-12-25T08:03:00Z',
        isOnline: false,
        avatarUrl: null,
        data: {},
        anonymous: true,
      },
    });
  });

  it('returns events for a user by id within dateRange', async () => {
    const response = await postUserEvents(
      { id: '3' },
      {
        dateRange: ['2026-01-19T00:00:00Z', '2026-01-19T23:59:59Z'],
      },
      isolated.authHeaders,
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      period: {
        from: '2026-01-19T00:00:00Z',
        to: '2026-01-19T23:59:59Z',
      },
      pagination: {
        limit: 100,
        offset: 0,
        returned: 5,
      },
      events: [
        {
          sessionId: `${isolated.projectId}_s3`,
          name: 'signup',
          isPageView: false,
          createdAt: '2026-01-19T09:15:00Z',
          origin: 'https://example.com',
          path: '/signup',
          hash: null,
          data: { plan: 'pro' },
        },
        {
          sessionId: `${isolated.projectId}_s3`,
          name: 'signup',
          isPageView: false,
          createdAt: '2026-01-19T09:11:00Z',
          origin: 'https://example.com',
          path: '/signup',
          hash: null,
          data: { plan: 'starter' },
        },
        {
          sessionId: `${isolated.projectId}_s3`,
          name: '$$pageView',
          isPageView: true,
          createdAt: '2026-01-19T09:10:00Z',
          origin: 'https://example.com',
          path: '/pricing',
          hash: null,
          data: {},
        },
        {
          sessionId: `${isolated.projectId}_s3`,
          name: '$$pageView',
          isPageView: true,
          createdAt: '2026-01-19T09:05:00Z',
          origin: 'https://example.com',
          path: '/features',
          hash: null,
          data: {},
        },
        {
          sessionId: `${isolated.projectId}_s3`,
          name: '$$pageView',
          isPageView: true,
          createdAt: '2026-01-19T09:01:00Z',
          origin: 'https://example.com',
          path: '/',
          hash: null,
          data: {},
        },
      ],
    });
  });

  it('filters user events by sessionId', async () => {
    const matching = await postUserEvents(
      { id: '3' },
      {
        dateRange: ['2026-01-19T00:00:00Z', '2026-01-19T23:59:59Z'],
        sessionId: `${isolated.projectId}_s3`,
      },
      isolated.authHeaders,
    );

    expect(matching.status).toBe(200);
    await expect(matching.json()).resolves.toMatchObject({
      pagination: { returned: 5 },
    });

    const nonMatching = await postUserEvents(
      { id: '3' },
      {
        dateRange: ['2026-01-19T00:00:00Z', '2026-01-19T23:59:59Z'],
        sessionId: 'non-existent-session',
      },
      isolated.authHeaders,
    );

    expect(nonMatching.status).toBe(200);
    await expect(nonMatching.json()).resolves.toMatchObject({
      pagination: { returned: 0 },
      events: [],
    });
  });

  it('returns sessions with metadata and event counts for a user by id', async () => {
    const response = await postUserSessions(
      { id: '3' },
      {
        dateRange: ['2026-01-19T00:00:00Z', '2026-01-19T23:59:59Z'],
      },
      isolated.authHeaders,
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      period: {
        from: '2026-01-19T00:00:00Z',
        to: '2026-01-19T23:59:59Z',
      },
      pagination: {
        limit: 100,
        offset: 0,
        returned: 1,
      },
      sessions: [
        {
          id: `${isolated.projectId}_s3`,
          startedAt: '2026-01-19T09:00:00Z',
          endedAt: '2026-01-19T09:20:00Z',
          duration: 120,
          isOnline: false,
          pageviews: 3,
          events: 2,
          browser: 'Safari',
          os: 'macOS',
          deviceType: 'desktop',
          country: 'US',
          city: 'San Francisco',
          referrer: 'Newsletter',
          referrerUrl: 'https://newsletter.example.com',
          referrerType: 'email',
          origin: 'https://example.com',
          path: '/',
          utmSource: 'newsletter',
          utmMedium: 'email',
          utmCampaign: 'jan_push',
          utmContent: 'button',
          utmTerm: 'metrics',
        },
      ],
    });
  });

  it('returns sessions for a user by identifier and for anonymous users by id', async () => {
    const byIdentifier = await postUserSessions(
      { identifier: 'user-1' },
      {
        dateRange: ['2026-01-18T00:00:00Z', '2026-01-18T23:59:59Z'],
      },
      isolated.authHeaders,
    );

    expect(byIdentifier.status).toBe(200);
    await expect(byIdentifier.json()).resolves.toMatchObject({
      pagination: { returned: 1 },
      sessions: [
        {
          id: `${isolated.projectId}_s1`,
          duration: 60,
          pageviews: 1,
          events: 1,
          browser: 'Chrome',
          os: 'macOS',
          deviceType: 'desktop',
        },
      ],
    });

    const anonymous = await postUserSessions({ id: '5' }, { dateRange: '30days' }, isolated.authHeaders);

    expect(anonymous.status).toBe(200);
    await expect(anonymous.json()).resolves.toMatchObject({
      pagination: { returned: 1 },
      sessions: [
        {
          id: `${isolated.projectId}_s5`,
          startedAt: '2025-12-25T08:00:00Z',
          endedAt: '2025-12-25T08:03:00Z',
          duration: 45,
          pageviews: 1,
          events: 0,
          country: 'DE',
          city: 'Berlin',
          referrer: null,
          referrerUrl: null,
          referrerType: 'none',
        },
      ],
    });
  });

  it('returns 404 when retrieving sessions for unknown identifier', async () => {
    const response = await postUserSessions(
      { identifier: 'does-not-exist@example.com' },
      { dateRange: '30days' },
      isolated.authHeaders,
    );

    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toEqual({
      error: {
        code: 'USER_NOT_FOUND',
        message: 'User not found',
      },
    });
  });

  it('returns events for a user by identifier', async () => {
    const response = await postUserEvents(
      { identifier: 'user-1' },
      {
        dateRange: ['2026-01-18T00:00:00Z', '2026-01-18T23:59:59Z'],
      },
      isolated.authHeaders,
    );

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.pagination.returned).toBe(2);
    expect(body.events.map((event: { createdAt: string }) => event.createdAt)).toEqual([
      '2026-01-18T09:02:00Z',
      '2026-01-18T09:01:00Z',
    ]);
  });

  it('applies event filters on returned user events', async () => {
    const response = await postUserEvents(
      { id: '3' },
      {
        dateRange: ['2026-01-19T00:00:00Z', '2026-01-19T23:59:59Z'],
        filters: [
          {
            type: 'event',
            name: {
              operator: 'eq',
              value: 'signup',
            },
          },
        ],
      },
      isolated.authHeaders,
    );

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.events).toHaveLength(2);
    expect(body.events.every((event: { name: string }) => event.name === 'signup')).toBe(true);
  });

  it('supports limit and offset pagination for user events', async () => {
    const response = await postUserEvents(
      { id: '3' },
      {
        dateRange: ['2026-01-19T00:00:00Z', '2026-01-19T23:59:59Z'],
        limit: 2,
        offset: 1,
      },
      isolated.authHeaders,
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      pagination: {
        limit: 2,
        offset: 1,
        returned: 2,
      },
      events: [{ createdAt: '2026-01-19T09:11:00Z' }, { createdAt: '2026-01-19T09:10:00Z' }],
    });
  });

  it('returns 404 when retrieving events for unknown identifier', async () => {
    const response = await postUserEvents(
      { identifier: 'does-not-exist@example.com' },
      {
        dateRange: '30days',
      },
      isolated.authHeaders,
    );

    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toEqual({
      error: {
        code: 'USER_NOT_FOUND',
        message: 'User not found',
      },
    });
  });

  it('returns PLAN_LIMIT_EXCEEDED when events dateRange exceeds free-plan retention', async () => {
    const response = await postUserEvents(
      { id: '3' },
      {
        dateRange: '1year',
      },
      isolated.authHeaders,
    );

    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toMatchObject({
      error: {
        code: 'PLAN_LIMIT_EXCEEDED',
      },
    });
  });
});
