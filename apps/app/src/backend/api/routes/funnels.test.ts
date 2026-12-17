import { clickhouseEvent } from 'clickhouse';
import { format, subDays } from 'date-fns';
import type { Mock } from 'vitest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPublicApi } from '../index';

const { findByKeyHashMock, findByProjectIdMock, findByIdMock, getRedisClientMock } = vi.hoisted(() => ({
  findByKeyHashMock: vi.fn(),
  findByProjectIdMock: vi.fn(),
  findByIdMock: vi.fn(),
  getRedisClientMock: vi.fn(),
}));

vi.mock('database', () => ({
  dbApiKey: {
    findByKeyHash: findByKeyHashMock,
  },
  dbFunnel: {
    findByProjectId: findByProjectIdMock,
    findById: findByIdMock,
  },
}));

vi.mock('../../utils/redis', () => ({
  getRedisClient: getRedisClientMock,
}));

describe('GET /api/v1/funnels', () => {
  const findByKeyHash = findByKeyHashMock as Mock;
  const findByProjectId = findByProjectIdMock as Mock;
  const findById = findByIdMock as Mock;
  const getRedisClient = getRedisClientMock as Mock;
  const getFunnelResultsSpy = vi.spyOn(clickhouseEvent, 'getFunnelResults');
  const getActiveUsersSpy = vi.spyOn(clickhouseEvent, 'getActiveUsers');

  beforeEach(() => {
    findByKeyHash.mockReset();
    findByProjectId.mockReset();
    findById.mockReset();
    getRedisClient.mockReset();
    getFunnelResultsSpy.mockReset();
    getActiveUsersSpy.mockReset();
    getRedisClient.mockResolvedValue({
      eval: vi.fn().mockResolvedValue([1, 60]),
    });
  });

  function mockValidApiKey() {
    findByKeyHash.mockResolvedValueOnce({
      id: 'key_123',
      projectId: '100',
      project: {
        id: '100',
        name: 'Public API Project',
        domain: 'example.com',
        token: 'project_token_123',
        createdAt: new Date('2026-02-07T12:00:00.000Z'),
        firstEventAt: null,
        publicDashboard: false,
        excludedIps: '',
        excludedCountries: '',
      },
    });
  }

  it('returns 401 when Authorization header is missing', async () => {
    const app = createPublicApi();
    const response = await app.request('/v1/funnels', { method: 'GET' });

    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toEqual({
      error: {
        code: 'UNAUTHORIZED',
        message: 'Missing API key. Use Authorization: Bearer <key>',
      },
    });
  });

  it('returns an empty list when project has no funnels', async () => {
    mockValidApiKey();
    findByProjectId.mockResolvedValueOnce([]);

    const app = createPublicApi();
    const response = await app.request('/v1/funnels', {
      method: 'GET',
      headers: {
        Authorization: 'Bearer vem_abcdefghijklmnopqrstuvwxyz123456',
      },
    });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      funnels: [],
    });
  });

  it('returns saved funnels for the authenticated project', async () => {
    const createdAt = new Date('2026-03-01T10:00:00.000Z');
    const updatedAt = new Date('2026-03-02T11:30:00.000Z');

    mockValidApiKey();

    findByProjectId.mockResolvedValueOnce([
      {
        id: '550e8400-e29b-41d4-a716-446655440000',
        projectId: '100',
        name: 'Signup Funnel',
        icon: 'rocket',
        steps: [
          {
            id: 'step_1',
            name: '',
            filter: {
              type: 'page',
              pathFilter: {
                operator: 'is',
                value: '/',
              },
            },
          },
          {
            id: 'step_2',
            name: 'Checkout',
            filter: {
              type: 'event',
              nameFilter: {
                operator: 'is',
                value: 'PurchaseCompleted',
              },
            },
          },
        ],
        createdAt,
        updatedAt,
      },
    ]);

    const app = createPublicApi();
    const response = await app.request('/v1/funnels', {
      method: 'GET',
      headers: {
        Authorization: 'Bearer vem_abcdefghijklmnopqrstuvwxyz123456',
      },
    });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      funnels: [
        {
          id: '550e8400-e29b-41d4-a716-446655440000',
          name: 'Signup Funnel',
          icon: 'rocket',
          steps: [
            {
              id: 'step_1',
              name: 'Step 1',
              filter: {
                type: 'page',
                path: {
                  operator: 'eq',
                  value: '/',
                },
              },
            },
            {
              id: 'step_2',
              name: 'Checkout',
              filter: {
                type: 'event',
                name: {
                  operator: 'eq',
                  value: 'PurchaseCompleted',
                },
              },
            },
          ],
          createdAt: createdAt.toISOString(),
          updatedAt: updatedAt.toISOString(),
        },
      ],
    });
  });

  it('returns funnel results for a single funnel', async () => {
    const createdAt = new Date('2026-03-01T10:00:00.000Z');
    const updatedAt = new Date('2026-03-02T11:30:00.000Z');
    const funnelId = '550e8400-e29b-41d4-a716-446655440000';

    // Use dates within the last 30 days to avoid retention restrictions for free plans
    const startDateStr = format(subDays(new Date(), 3), 'yyyy-MM-dd');
    const endDateStr = format(subDays(new Date(), 2), 'yyyy-MM-dd');

    mockValidApiKey();
    findById.mockResolvedValueOnce({
      id: funnelId,
      projectId: '100',
      name: 'Signup Funnel',
      icon: 'rocket',
      steps: [
        {
          id: 'step_1',
          name: '',
          filter: {
            type: 'page',
            pathFilter: {
              operator: 'is',
              value: '/',
            },
          },
        },
        {
          id: 'step_2',
          name: 'Checkout',
          filter: {
            type: 'event',
            nameFilter: {
              operator: 'is',
              value: 'PurchaseCompleted',
            },
          },
        },
      ],
      createdAt,
      updatedAt,
    });
    getFunnelResultsSpy.mockResolvedValueOnce([
      { funnelStage: 1, userCount: 120 },
      { funnelStage: 2, userCount: 45 },
    ]);
    getActiveUsersSpy.mockResolvedValueOnce(230);

    const app = createPublicApi();
    const response = await app.request(`/v1/funnels/${funnelId}`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer vem_abcdefghijklmnopqrstuvwxyz123456',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        dateRange: [startDateStr, endDateStr],
      }),
    });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      period: {
        from: `${startDateStr}T00:00:00Z`,
        to: `${endDateStr}T23:59:59Z`,
      },
      query: {
        dateRange: [startDateStr, endDateStr],
      },
      funnel: {
        id: funnelId,
        name: 'Signup Funnel',
        icon: 'rocket',
        steps: [
          {
            id: 'step_1',
            name: 'Step 1',
            filter: {
              type: 'page',
              path: {
                operator: 'eq',
                value: '/',
              },
            },
          },
          {
            id: 'step_2',
            name: 'Checkout',
            filter: {
              type: 'event',
              name: {
                operator: 'eq',
                value: 'PurchaseCompleted',
              },
            },
          },
        ],
        createdAt: createdAt.toISOString(),
        updatedAt: updatedAt.toISOString(),
      },
      results: {
        activeUsers: 230,
        steps: [
          { id: 'step_1', name: 'Step 1', users: 120, conversionRate: 100 },
          { id: 'step_2', name: 'Checkout', users: 45, conversionRate: 37.5 },
        ],
        conversionRate: 37.5,
        activeUserConversionRate: 19.57,
      },
    });
  });

  it('returns 404 when funnel does not exist', async () => {
    const funnelId = '550e8400-e29b-41d4-a716-446655440000';
    mockValidApiKey();
    findById.mockResolvedValueOnce(null);

    const app = createPublicApi();
    const response = await app.request(`/v1/funnels/${funnelId}`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer vem_abcdefghijklmnopqrstuvwxyz123456',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        dateRange: '30days',
      }),
    });

    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toEqual({
      error: {
        code: 'FUNNEL_NOT_FOUND',
        message: 'Funnel not found',
      },
    });
  });

  it('returns 404 when funnel belongs to a different project', async () => {
    const funnelId = '550e8400-e29b-41d4-a716-446655440000';
    mockValidApiKey();
    findById.mockResolvedValueOnce({
      id: funnelId,
      projectId: '999',
      name: 'Other Project Funnel',
      icon: null,
      steps: [],
      createdAt: new Date('2026-03-01T10:00:00.000Z'),
      updatedAt: new Date('2026-03-01T10:00:00.000Z'),
    });

    const app = createPublicApi();
    const response = await app.request(`/v1/funnels/${funnelId}`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer vem_abcdefghijklmnopqrstuvwxyz123456',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        dateRange: '30days',
      }),
    });

    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toEqual({
      error: {
        code: 'FUNNEL_NOT_FOUND',
        message: 'Funnel not found',
      },
    });
  });

  it('returns 403 when dateRange exceeds plan retention limits', async () => {
    const funnelId = '550e8400-e29b-41d4-a716-446655440000';
    mockValidApiKey();
    findById.mockResolvedValueOnce({
      id: funnelId,
      projectId: '100',
      name: 'Signup Funnel',
      icon: null,
      steps: [],
      createdAt: new Date('2026-03-01T10:00:00.000Z'),
      updatedAt: new Date('2026-03-01T10:00:00.000Z'),
    });

    const app = createPublicApi();
    const response = await app.request(`/v1/funnels/${funnelId}`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer vem_abcdefghijklmnopqrstuvwxyz123456',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        dateRange: '1year',
      }),
    });

    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toEqual({
      error: {
        code: 'PLAN_LIMIT_EXCEEDED',
        message: 'Upgrade to the Professional plan for longer data retention',
      },
    });
  });

  it('supports optional query-time conversionWindow parameter', async () => {
    const createdAt = new Date('2026-03-01T10:00:00.000Z');
    const updatedAt = new Date('2026-03-02T11:30:00.000Z');
    const funnelId = '550e8400-e29b-41d4-a716-446655440000';
    const startDateStr = format(subDays(new Date(), 3), 'yyyy-MM-dd');
    const endDateStr = format(subDays(new Date(), 2), 'yyyy-MM-dd');

    mockValidApiKey();
    findById.mockResolvedValueOnce({
      id: funnelId,
      projectId: '100',
      name: 'Signup Funnel',
      icon: 'rocket',
      steps: [
        {
          id: 'step_1',
          name: 'Signup',
          filter: { type: 'event', nameFilter: { operator: 'is', value: 'Signup' } },
        },
        {
          id: 'step_2',
          name: 'Paid',
          filter: { type: 'event', nameFilter: { operator: 'is', value: 'SubscriptionCreated' } },
        },
      ],
      createdAt,
      updatedAt,
    });
    getFunnelResultsSpy.mockResolvedValueOnce([
      { funnelStage: 1, userCount: 50 },
      { funnelStage: 2, userCount: 5 },
    ]);
    getActiveUsersSpy.mockResolvedValueOnce(100);

    const app = createPublicApi();
    const response = await app.request(`/v1/funnels/${funnelId}`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer vem_abcdefghijklmnopqrstuvwxyz123456',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        dateRange: [startDateStr, endDateStr],
        conversionWindow: '7days',
      }),
    });

    expect(response.status).toBe(200);
    expect(getFunnelResultsSpy).toHaveBeenCalledWith(
      BigInt(100),
      expect.any(Array),
      expect.any(Date),
      expect.any(Date),
      '7days',
      '',
    );
    const body = await response.json();
    expect(body.query.conversionWindow).toBe('7days');
  });

  it('supports filtering funnel results by firstVisit attributes', async () => {
    const createdAt = new Date('2026-03-01T10:00:00.000Z');
    const updatedAt = new Date('2026-03-02T11:30:00.000Z');
    const funnelId = '550e8400-e29b-41d4-a716-446655440000';
    const startDateStr = format(subDays(new Date(), 3), 'yyyy-MM-dd');
    const endDateStr = format(subDays(new Date(), 2), 'yyyy-MM-dd');

    mockValidApiKey();
    findById.mockResolvedValueOnce({
      id: funnelId,
      projectId: '100',
      name: 'Signup Funnel',
      icon: 'rocket',
      steps: [
        {
          id: 'step_1',
          name: 'Signup',
          filter: { type: 'event', nameFilter: { operator: 'is', value: 'Signup' } },
        },
        {
          id: 'step_2',
          name: 'Paid',
          filter: { type: 'event', nameFilter: { operator: 'is', value: 'SubscriptionCreated' } },
        },
      ],
      createdAt,
      updatedAt,
    });
    getFunnelResultsSpy.mockResolvedValueOnce([
      { funnelStage: 1, userCount: 12 },
      { funnelStage: 2, userCount: 4 },
    ]);
    getActiveUsersSpy.mockResolvedValueOnce(20);

    const firstVisitFilter = {
      type: 'firstVisit' as const,
      path: { operator: 'startsWith' as const, value: '/blog' },
      referrerType: { operator: 'oneOf' as const, value: ['search'] },
      utmSource: { operator: 'eq' as const, value: 'google' },
    };

    const app = createPublicApi();
    const response = await app.request(`/v1/funnels/${funnelId}`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer vem_abcdefghijklmnopqrstuvwxyz123456',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        dateRange: [startDateStr, endDateStr],
        filters: [firstVisitFilter],
      }),
    });

    expect(response.status).toBe(200);
    const passedFilterQueries = getFunnelResultsSpy.mock.calls[0]?.[5] as string;
    expect(passedFilterQueries).toContain('FROM user');
    expect(passedFilterQueries).toContain(`argMax(pathname, updatedAt) ILIKE '/blog%'`);
    expect(passedFilterQueries).toContain(`argMax(referrerType, updatedAt) IN ('search')`);
    expect(passedFilterQueries).toContain(`argMax(utmSource, updatedAt) = 'google'`);
    expect(passedFilterQueries).toContain('FROM session_v3 FINAL');
    expect(passedFilterQueries).toContain(`argMin(pathname, startedAt) ILIKE '/blog%'`);

    const body = await response.json();
    expect(body.query.filters).toEqual([firstVisitFilter]);
  });
});
