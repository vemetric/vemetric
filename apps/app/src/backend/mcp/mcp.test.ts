import { createHash } from 'node:crypto';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { getMcpUrl } from '@vemetric/common/env';
import type * as clickhouse from 'clickhouse';
import { Hono } from 'hono';
import type { Mock } from 'vitest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMcpApp } from './index';

const {
  findByKeyHashMock,
  findByIdMock,
  findByOrganizationIdMock,
  findByIdsMock,
  getRedisClientMock,
  getFilterableDataMock,
  getEventPropertiesMock,
  queryUsersMock,
  getLatestEventsByUserIdMock,
  getSessionSummariesByUserIdMock,
  findUserByIdMock,
  findUserByIdentifierMock,
  findLatestSessionByUserIdMock,
  getLatestSessionsByUserIdMock,
  findFunnelByIdMock,
  getFunnelResultsMock,
  getActiveUsersMock,
  findAccessTokenMock,
  findConnectionMock,
  getUserOrganizationsWithProjectsMock,
  findOrganizationByIdMock,
} = vi.hoisted(() => ({
  findByKeyHashMock: vi.fn(),
  findByIdMock: vi.fn(),
  findByOrganizationIdMock: vi.fn(),
  findByIdsMock: vi.fn(),
  getRedisClientMock: vi.fn(),
  getFilterableDataMock: vi.fn(),
  getEventPropertiesMock: vi.fn(),
  queryUsersMock: vi.fn(),
  getLatestEventsByUserIdMock: vi.fn(),
  getSessionSummariesByUserIdMock: vi.fn(),
  findUserByIdMock: vi.fn(),
  findUserByIdentifierMock: vi.fn(),
  findLatestSessionByUserIdMock: vi.fn(),
  getLatestSessionsByUserIdMock: vi.fn(),
  findFunnelByIdMock: vi.fn(),
  getFunnelResultsMock: vi.fn(),
  getActiveUsersMock: vi.fn(),
  findAccessTokenMock: vi.fn(),
  findConnectionMock: vi.fn(),
  getUserOrganizationsWithProjectsMock: vi.fn(),
  findOrganizationByIdMock: vi.fn(),
}));

vi.mock('database', () => ({
  dbApiKey: {
    findByKeyHash: findByKeyHashMock,
  },
  dbProject: {
    findById: findByIdMock,
    findByOrganizationId: findByOrganizationIdMock,
    findByIds: findByIdsMock,
  },
  dbFunnel: {
    findById: findFunnelByIdMock,
  },
  dbOauth: {
    findAccessToken: findAccessTokenMock,
    findConnection: findConnectionMock,
  },
  dbOrganization: {
    getUserOrganizationsWithProjects: getUserOrganizationsWithProjectsMock,
    findById: findOrganizationByIdMock,
  },
}));

vi.mock('../utils/redis', () => ({
  getRedisClient: getRedisClientMock,
}));

vi.mock('clickhouse', async (importOriginal) => ({
  ...(await importOriginal<typeof clickhouse>()),
  clickhouseEvent: {
    getFilterableData: getFilterableDataMock,
    getEventProperties: getEventPropertiesMock,
    queryUsers: queryUsersMock,
    getLatestEventsByUserId: getLatestEventsByUserIdMock,
    getSessionSummariesByUserId: getSessionSummariesByUserIdMock,
    getFunnelResults: getFunnelResultsMock,
    getActiveUsers: getActiveUsersMock,
  },
  clickhouseUser: {
    findById: findUserByIdMock,
    findByIdentifier: findUserByIdentifierMock,
  },
  clickhouseSession: {
    findLatestByUserId: findLatestSessionByUserIdMock,
    getLatestSessionsByUserId: getLatestSessionsByUserIdMock,
  },
}));

const API_KEY = 'vem_abcdefghijklmnopqrstuvwxyz123456';
const MCP_URL = 'http://app.vemetric.localhost/mcp';

function project(id: string, name: string, organizationId = 'org_1') {
  return {
    id,
    name,
    domain: `${name.toLowerCase()}.example.com`,
    token: `token_${id}`,
    organizationId,
    createdAt: new Date('2026-02-07T12:00:00.000Z'),
    firstEventAt: new Date('2026-02-08T09:00:00.000Z'),
    publicDashboard: false,
    excludedIps: '1.2.3.4',
    excludedCountries: null,
  };
}

const shop = project('100', 'Shop');
const blog = project('200', 'Blog');

const organization = { id: 'org_1', customPlanEvents: null, billingInfo: null };

function projectKey() {
  return {
    id: 'key_project',
    keyPrefix: 'vem_abcd',
    organizationId: 'org_1',
    organization,
    projectId: shop.id,
    allProjects: false,
    project: shop,
    projects: [],
  };
}

function organizationKey({ allProjects = false, projectIds = [] as string[] } = {}) {
  return {
    id: 'key_org',
    keyPrefix: 'vem_abcd',
    organizationId: 'org_1',
    organization,
    projectId: null,
    allProjects,
    project: null,
    projects: projectIds.map((projectId) => ({ projectId })),
  };
}

const app = new Hono().route('/mcp', createMcpApp());
const protocolVersions: Array<string | null> = [];
const fetchFromApp = async (url: string | URL, init?: RequestInit) => {
  protocolVersions.push(new Headers(init?.headers).get('MCP-Protocol-Version'));
  return app.request(url.toString(), init);
};

const clients: Client[] = [];

async function connect({ modern = false, token = API_KEY } = {}) {
  const client = new Client(
    { name: 'vemetric-test', version: '1.0.0' },
    modern ? { versionNegotiation: { mode: 'auto' } } : undefined,
  );
  const transport = new StreamableHTTPClientTransport(new URL(MCP_URL), {
    fetch: fetchFromApp,
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  });
  await client.connect(transport);
  clients.push(client);
  return client;
}

function textOf(result: Awaited<ReturnType<Client['callTool']>>) {
  const [content] = result.content as Array<{ type: string; text: string }>;
  return content.text;
}

describe('MCP server', () => {
  const findByKeyHash = findByKeyHashMock as Mock;
  const findById = findByIdMock as Mock;
  const findByOrganizationId = findByOrganizationIdMock as Mock;
  const findByIds = findByIdsMock as Mock;
  const getRedisClient = getRedisClientMock as Mock;
  const getFilterableData = getFilterableDataMock as Mock;
  let evalMock: Mock;

  beforeEach(() => {
    vi.clearAllMocks();
    protocolVersions.length = 0;
    evalMock = vi.fn().mockResolvedValue([1, 60]);
    getRedisClient.mockResolvedValue({ eval: evalMock });
    findByKeyHash.mockResolvedValue(projectKey());
    findById.mockImplementation(async (id: string) => [shop, blog].find((candidate) => candidate.id === id) ?? null);
    findByOrganizationId.mockResolvedValue([shop, blog]);
    findByIds.mockImplementation(async ({ ids }: { ids: string[] }) =>
      [shop, blog].filter((candidate) => ids.includes(candidate.id)),
    );
    getFilterableData.mockResolvedValue({
      eventNames: ['signup', 'purchase'],
      pages: { pathnames: ['/pricing', '/', '/blog'], origins: [], clientNames: [], deviceTypes: [], osNames: [] },
      sources: {
        referrers: [],
        referrerTypes: [],
        utmCampaigns: [],
        utmContents: [],
        utmMediums: [],
        utmSources: [],
        utmTerms: [],
        countryCodes: ['DE', 'US'],
        cities: [],
      },
    });
  });

  afterEach(async () => {
    await Promise.all(clients.splice(0).map((client) => client.close()));
  });

  describe('authentication', () => {
    it('rejects requests without an API key with 401 and a WWW-Authenticate header', async () => {
      const response = await app.request('/mcp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      });

      expect(response.status).toBe(401);
      expect(response.headers.get('WWW-Authenticate')).toContain('Bearer');
      expect(findByKeyHash).not.toHaveBeenCalled();
    });

    it('rejects unknown API keys', async () => {
      findByKeyHash.mockResolvedValue(null);

      await expect(connect()).rejects.toThrow();
    });
  });

  describe('tools', () => {
    it('lists the read-only tools', async () => {
      const client = await connect();

      const { tools } = await client.listTools();

      expect(tools.map((tool) => tool.name)).toEqual([
        'list_projects',
        'get_project',
        'query_analytics',
        'list_filter_values',
        'list_event_properties',
        'list_users',
        'get_user',
        'get_user_sessions',
        'get_user_events',
        'list_funnels',
        'get_funnel_results',
      ]);
      for (const tool of tools) {
        expect(tool.annotations, tool.name).toEqual({
          readOnlyHint: true,
          destructiveHint: false,
          openWorldHint: false,
        });
        expect(tool.description, tool.name).toBeTruthy();
      }
      const queryAnalytics = tools.find((tool) => tool.name === 'query_analytics');
      expect(queryAnalytics?.inputSchema.properties).toMatchObject({
        projectId: { type: 'string' },
        limit: { type: 'integer', default: 100 },
      });
      expect(queryAnalytics?.inputSchema.required).toEqual(['dateRange']);
    });

    it('serves clients of the 2026-07-28 protocol revision too', async () => {
      const client = await connect({ modern: true });

      const result = await client.callTool({ name: 'list_projects', arguments: {} });

      expect(result.isError).toBeFalsy();
      expect(result.structuredContent).toEqual({
        projects: [{ id: shop.id, name: 'Shop', domain: 'shop.example.com' }],
      });
      expect(protocolVersions.at(-1)).toBe('2026-07-28');
    });

    it("returns the project without its token, with the plan and today's date", async () => {
      const client = await connect();

      const result = await client.callTool({ name: 'get_project', arguments: {} });

      expect(result.isError).toBeFalsy();
      expect(result.structuredContent).toEqual({
        project: {
          id: shop.id,
          name: 'Shop',
          domain: 'shop.example.com',
          createdAt: '2026-02-07T12:00:00.000Z',
          firstEventAt: '2026-02-08T09:00:00.000Z',
        },
        plan: { name: 'Free', dataRetention: expect.stringContaining('Last 30 days') },
        today: new Date().toISOString().slice(0, 10),
      });
      expect(JSON.parse(textOf(result))).toEqual(result.structuredContent);
    });

    it('returns filter values with a hasMore flag and without the echoed query', async () => {
      const client = await connect();

      const result = await client.callTool({
        name: 'list_filter_values',
        arguments: { dateRange: '7days', fields: ['page:path'], limit: 2 },
      });

      expect(result.isError).toBeFalsy();
      expect(result.structuredContent).toEqual({
        period: expect.any(Object),
        data: [
          {
            field: 'page:path',
            values: ['/', '/blog'],
            pagination: { limit: 2, offset: 0, returned: 2, hasMore: true },
          },
        ],
      });
    });

    it('returns the properties of several events at once', async () => {
      (getEventPropertiesMock as Mock).mockResolvedValue([
        { eventName: 'signup', name: 'plan', count: 40, users: 30 },
        { eventName: 'signup', name: 'source', count: 12, users: 10 },
      ]);
      const client = await connect();

      const result = await client.callTool({
        name: 'list_event_properties',
        arguments: { eventNames: ['signup', 'purchase'], dateRange: '30days', limit: 2 },
      });

      expect(result.isError).toBeFalsy();
      expect(result.structuredContent).toEqual({
        period: expect.any(Object),
        data: [
          {
            eventName: 'signup',
            properties: [
              { name: 'plan', events: 40, users: 30 },
              { name: 'source', events: 12, users: 10 },
            ],
            pagination: { limit: 2, offset: 0, returned: 2, hasMore: true },
          },
          { eventName: 'purchase', properties: [], pagination: { limit: 2, offset: 0, returned: 0, hasMore: false } },
        ],
      });
    });

    it('returns invalid input as a tool error', async () => {
      const client = await connect();

      const result = await client.callTool({
        name: 'query_analytics',
        arguments: { dateRange: '7days', groupBy: ['country', 'city'] },
      });

      expect(result.isError).toBe(true);
      expect(textOf(result)).toContain('groupBy can include max one item');
    });

    it('finds users by name or identifier and includes online status', async () => {
      (queryUsersMock as Mock).mockResolvedValue([
        {
          id: BigInt(7),
          identifier: 'u-7',
          displayName: 'octocat',
          countryCode: 'DE',
          lastSeenAt: '2026-02-09 10:05:00',
          isOnline: true,
        },
      ]);
      const client = await connect();

      const result = await client.callTool({
        name: 'list_users',
        arguments: { projectId: shop.id, dateRange: '30days', search: '  Octo ' },
      });

      expect(result.isError).toBeFalsy();
      expect(queryUsersMock).toHaveBeenCalledWith(expect.objectContaining({ projectId: BigInt(100), search: 'Octo' }));
      expect(result.structuredContent).toMatchObject({
        users: [{ id: '7', displayName: 'octocat', lastSeenAt: '2026-02-09T10:05:00Z', isOnline: true }],
      });
    });

    it('returns online status and session-aware lastSeenAt in get_user', async () => {
      const now = new Date();
      const eventAt = new Date(now.getTime() - 120_000).toISOString().replace('T', ' ').replace('Z', '');
      const sessionEndedAt = new Date(now.getTime() - 15_000).toISOString().replace('T', ' ').replace('Z', '');
      const expectedLastSeenAt = new Date(now.getTime() - 15_000).toISOString().replace(/\.\d{3}Z$/, 'Z');

      (findUserByIdentifierMock as Mock).mockResolvedValue({
        id: BigInt(7),
        identifier: 'u-7',
        displayName: 'octocat',
        countryCode: 'DE',
        city: 'Berlin',
        firstSeenAt: '2026-02-01 08:00:00',
        origin: 'https://shop.example.com',
        pathname: '/pricing',
        referrer: 'Google',
        referrerUrl: 'https://google.com',
        referrerType: 'search',
        utmSource: '',
        utmMedium: '',
        utmCampaign: '',
        utmContent: '',
        utmTerm: '',
        avatarUrl: 'https://cdn.example.com/a.png',
        customData: { plan: 'pro' },
      });
      (getLatestEventsByUserIdMock as Mock).mockResolvedValue([
        {
          id: 'evt-1',
          sessionId: 'sess-1',
          createdAt: eventAt,
          countryCode: 'DE',
          city: 'Berlin',
        },
      ]);
      (findLatestSessionByUserIdMock as Mock).mockResolvedValue({
        id: 'sess-1',
        startedAt: eventAt,
        endedAt: sessionEndedAt,
        duration: 105,
        countryCode: 'DE',
        city: 'Berlin',
      });
      const client = await connect();

      const result = await client.callTool({
        name: 'get_user',
        arguments: { projectId: shop.id, identifier: 'u-7' },
      });

      expect(result.isError).toBeFalsy();
      expect(result.structuredContent).toEqual({
        user: {
          id: '7',
          identifier: 'u-7',
          displayName: 'octocat',
          country: 'DE',
          city: 'Berlin',
          lastSeenAt: expectedLastSeenAt,
          isOnline: true,
          firstSeenAt: '2026-02-01T08:00:00Z',
          firstVisit: {
            referrer: 'Google',
            referrerUrl: 'https://google.com',
            referrerType: 'search',
            origin: 'https://shop.example.com',
            path: '/pricing',
            utmSource: null,
            utmMedium: null,
            utmCampaign: null,
            utmContent: null,
            utmTerm: null,
          },
          data: { plan: 'pro' },
          anonymous: false,
        },
      });
    });

    it('falls back to latestEvent countryCode when user.countryCode is NUL-padded in get_user', async () => {
      (findUserByIdentifierMock as Mock).mockResolvedValue({
        id: BigInt(8),
        identifier: 'u-8',
        displayName: 'Kosovo User',
        countryCode: '\0\0',
        city: '',
        firstSeenAt: '2026-02-01 08:00:00',
        origin: '',
        pathname: '',
        customData: {},
      });
      (getLatestEventsByUserIdMock as Mock).mockResolvedValue([
        {
          id: 'evt-1',
          sessionId: 'sess-1',
          createdAt: '2026-02-08 10:00:00',
          countryCode: 'XK',
          city: 'Pristina',
        },
      ]);
      (findLatestSessionByUserIdMock as Mock).mockResolvedValue(null);
      const client = await connect();

      const result = await client.callTool({
        name: 'get_user',
        arguments: { projectId: shop.id, identifier: 'u-8' },
      });

      expect(result.isError).toBeFalsy();
      expect(result.structuredContent).toMatchObject({
        user: {
          id: '8',
          country: 'XK',
          city: 'Pristina',
        },
      });
    });

    it('returns user sessions with metadata and event counts in get_user_sessions', async () => {
      const now = new Date();
      const activeStart = new Date(now.getTime() - 180_000).toISOString().replace('T', ' ').replace('Z', '');
      const activeEnd = new Date(now.getTime() - 10_000).toISOString().replace('T', ' ').replace('Z', '');
      const expectedActiveStart = new Date(now.getTime() - 180_000).toISOString().replace(/\.\d{3}Z$/, 'Z');
      const expectedActiveEnd = new Date(now.getTime() - 10_000).toISOString().replace(/\.\d{3}Z$/, 'Z');

      (findUserByIdentifierMock as Mock).mockResolvedValue({ id: BigInt(7), identifier: 'u-7' });
      (getLatestSessionsByUserIdMock as Mock).mockResolvedValue([
        {
          id: 'sess-live',
          startedAt: activeStart,
          endedAt: activeEnd,
          duration: 170,
          countryCode: 'DE',
          city: 'Berlin',
          referrer: 'Google',
          referrerUrl: 'https://google.com',
          referrerType: 'search',
          origin: 'https://shop.example.com',
          pathname: '/pricing',
          utmSource: 'google',
          utmMedium: 'cpc',
          utmCampaign: 'spring',
          utmContent: '',
          utmTerm: '',
        },
        {
          id: 'sess-old',
          startedAt: '2026-02-08 10:00:00',
          endedAt: '2026-02-08 10:02:00',
          duration: 120,
          countryCode: '\0\0',
          city: '',
          referrer: '',
          referrerUrl: '',
          referrerType: 'none',
          origin: '',
          pathname: '',
          utmSource: '',
          utmMedium: '',
          utmCampaign: '',
          utmContent: '',
          utmTerm: '',
        },
      ]);
      (getSessionSummariesByUserIdMock as Mock).mockResolvedValue([
        {
          sessionId: 'sess-live',
          pageviews: 3,
          events: 1,
          clientName: 'Chrome',
          osName: 'macOS',
          deviceType: 'desktop',
        },
        {
          sessionId: 'sess-old',
          pageviews: 1,
          events: 0,
          clientName: 'Unknown',
          osName: '',
          deviceType: 'unknown',
        },
      ]);
      const client = await connect();

      const result = await client.callTool({
        name: 'get_user_sessions',
        arguments: { projectId: shop.id, identifier: 'u-7', dateRange: '7days', limit: 10 },
      });

      expect(result.isError).toBeFalsy();
      expect(getLatestSessionsByUserIdMock).toHaveBeenCalledWith(
        expect.objectContaining({
          projectId: BigInt(100),
          userId: BigInt(7),
          limit: 10,
          offset: 0,
        }),
      );
      expect(getSessionSummariesByUserIdMock).toHaveBeenCalledWith(BigInt(100), BigInt(7), ['sess-live', 'sess-old']);
      expect(result.structuredContent).toMatchObject({
        pagination: { limit: 10, offset: 0, returned: 2, hasMore: false },
        sessions: [
          {
            id: 'sess-live',
            startedAt: expectedActiveStart,
            endedAt: expectedActiveEnd,
            duration: 170,
            isOnline: true,
            pageviews: 3,
            events: 1,
            browser: 'Chrome',
            os: 'macOS',
            deviceType: 'desktop',
            country: 'DE',
            city: 'Berlin',
            referrer: 'Google',
            referrerUrl: 'https://google.com',
            referrerType: 'search',
            origin: 'https://shop.example.com',
            path: '/pricing',
            utmSource: 'google',
            utmMedium: 'cpc',
            utmCampaign: 'spring',
            utmContent: null,
            utmTerm: null,
          },
          {
            id: 'sess-old',
            duration: 120,
            isOnline: false,
            pageviews: 1,
            events: 0,
            browser: null,
            os: null,
            deviceType: null,
            country: null,
            city: null,
            referrer: null,
            referrerUrl: null,
            referrerType: 'none',
            origin: null,
            path: null,
          },
        ],
      });

      (getSessionSummariesByUserIdMock as Mock).mockClear();
      (getLatestSessionsByUserIdMock as Mock).mockResolvedValue([]);
      const emptyResult = await client.callTool({
        name: 'get_user_sessions',
        arguments: { projectId: shop.id, identifier: 'u-7', dateRange: '7days' },
      });

      expect(emptyResult.isError).toBeFalsy();
      expect(getSessionSummariesByUserIdMock).not.toHaveBeenCalled();
      expect(emptyResult.structuredContent).toMatchObject({ sessions: [] });
    });

    it('forwards sessionId filter in get_user_events without embedding sessions', async () => {
      (findUserByIdentifierMock as Mock).mockResolvedValue({ id: BigInt(7), identifier: 'u-7' });
      (getLatestEventsByUserIdMock as Mock).mockResolvedValue([
        {
          id: 'evt-1',
          sessionId: 'sess-live',
          name: 'signup',
          isPageView: false,
          createdAt: '2026-02-09 10:00:00',
          origin: 'https://shop.example.com',
          pathname: '/signup',
          urlHash: '',
          customData: { plan: 'pro' },
        },
      ]);
      const client = await connect();

      const result = await client.callTool({
        name: 'get_user_events',
        arguments: { projectId: shop.id, identifier: 'u-7', dateRange: '7days', sessionId: '  sess-live ' },
      });

      expect(result.isError).toBeFalsy();
      expect(getLatestEventsByUserIdMock).toHaveBeenCalledWith(
        expect.objectContaining({
          projectId: BigInt(100),
          userId: BigInt(7),
          sessionId: 'sess-live',
        }),
      );
      expect(result.structuredContent).toMatchObject({
        pagination: { limit: 50, offset: 0, returned: 1, hasMore: false },
        events: [{ sessionId: 'sess-live', name: 'signup', isPageView: false, path: '/signup', data: { plan: 'pro' } }],
      });
      expect(result.structuredContent).not.toHaveProperty('sessions');
    });

    it('passes optional conversionWindow in get_funnel_results', async () => {
      const funnelId = '550e8400-e29b-41d4-a716-446655440000';
      (findFunnelByIdMock as Mock).mockResolvedValue({
        id: funnelId,
        projectId: shop.id,
        name: 'Upgrade Funnel',
        icon: null,
        steps: [
          { id: 'step-1', name: 'Signup', filter: { type: 'event', nameFilter: { operator: 'is', value: 'Signup' } } },
          {
            id: 'step-2',
            name: 'Paid',
            filter: { type: 'event', nameFilter: { operator: 'is', value: 'SubscriptionCreated' } },
          },
        ],
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
        updatedAt: new Date('2026-01-01T00:00:00.000Z'),
      });
      (getFunnelResultsMock as Mock).mockResolvedValue([
        { funnelStage: 1, userCount: 20 },
        { funnelStage: 2, userCount: 5 },
      ]);
      (getActiveUsersMock as Mock).mockResolvedValue(100);
      const client = await connect();

      const result = await client.callTool({
        name: 'get_funnel_results',
        arguments: { projectId: shop.id, funnelId, dateRange: '30days', conversionWindow: '7days' },
      });

      expect(result.isError).toBeFalsy();
      expect(getFunnelResultsMock).toHaveBeenCalledWith(
        BigInt(100),
        expect.any(Array),
        expect.any(Date),
        undefined,
        '7days',
        '',
      );
      expect(result.structuredContent).toMatchObject({
        conversionWindow: '7days',
        results: { conversionRate: 25 },
      });
    });

    it('supports firstVisit filters in get_funnel_results', async () => {
      const funnelId = '550e8400-e29b-41d4-a716-446655440000';
      (findFunnelByIdMock as Mock).mockResolvedValue({
        id: funnelId,
        projectId: shop.id,
        name: 'Upgrade Funnel',
        icon: null,
        steps: [
          { id: 'step-1', name: 'Signup', filter: { type: 'event', nameFilter: { operator: 'is', value: 'Signup' } } },
          {
            id: 'step-2',
            name: 'Paid',
            filter: { type: 'event', nameFilter: { operator: 'is', value: 'SubscriptionCreated' } },
          },
        ],
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
        updatedAt: new Date('2026-01-01T00:00:00.000Z'),
      });
      (getFunnelResultsMock as Mock).mockResolvedValue([
        { funnelStage: 1, userCount: 10 },
        { funnelStage: 2, userCount: 4 },
      ]);
      (getActiveUsersMock as Mock).mockResolvedValue(20);
      const client = await connect();

      const result = await client.callTool({
        name: 'get_funnel_results',
        arguments: {
          projectId: shop.id,
          funnelId,
          dateRange: '30days',
          filters: [{ type: 'firstVisit', path: { operator: 'startsWith', value: '/blog' } }],
        },
      });

      expect(result.isError).toBeFalsy();
      const passedFilterQueries = (getFunnelResultsMock as Mock).mock.calls[0]?.[5] as string;
      expect(passedFilterQueries).toContain('FROM user');
      expect(passedFilterQueries).toContain(`argMax(pathname, updatedAt) ILIKE '/blog%'`);
      expect(result.structuredContent).toMatchObject({
        results: { conversionRate: 40 },
      });
    });

    it('validates filters of tools that only reference the filter format of query_analytics', async () => {
      const client = await connect();

      const result = await client.callTool({
        name: 'list_users',
        arguments: { dateRange: '7days', filters: [{ type: 'page', path: { operator: 'like', value: '/blog' } }] },
      });

      expect(result.isError).toBe(true);
      expect(textOf(result)).toContain('filters.0.path.operator');
    });

    it('keeps the tool definitions compact', async () => {
      const client = await connect();

      const { tools } = await client.listTools();

      // Only query_analytics carries the full filter schema (~7.5 KB), see createCompactFilters. The other tools describe
      // the filter shapes in text (~1 KB more), because clients like Claude.ai load tool definitions on demand. Raised
      // from 27,500 for the firstVisit:* grouping tokens, which appear in both the groupBy and the orderBy enum, from
      // 28,000 for the explicit destructiveHint on every tool, which ChatGPT's app directory requires, from 28,500 for
      // the dedicated get_user_sessions tool, and from 31,000 for the firstVisit filter variant on apiFilterSchema.
      expect(JSON.stringify(tools).length).toBeLessThan(33_500);
      const listUsers = tools.find((tool) => tool.name === 'list_users');
      expect(listUsers?.inputSchema.properties?.filters).toMatchObject({
        items: { type: 'object', properties: { type: { type: 'string' } } },
      });
    });
  });

  describe('project access', () => {
    it('lists the projects of an organization key', async () => {
      findByKeyHash.mockResolvedValue(organizationKey({ allProjects: true }));
      const client = await connect();

      const result = await client.callTool({ name: 'list_projects', arguments: {} });

      expect(result.structuredContent).toEqual({
        projects: [
          { id: blog.id, name: 'Blog', domain: 'blog.example.com' },
          { id: shop.id, name: 'Shop', domain: 'shop.example.com' },
        ],
      });
    });

    it('asks for a projectId when the credentials cover several projects', async () => {
      findByKeyHash.mockResolvedValue(organizationKey({ allProjects: true }));
      const client = await connect();

      const result = await client.callTool({ name: 'list_funnels', arguments: {} });

      expect(result.isError).toBe(true);
      expect(textOf(result)).toContain('Call list_projects');
    });

    it('uses the only project of an organization key without a projectId', async () => {
      findByKeyHash.mockResolvedValue(organizationKey({ projectIds: [blog.id] }));
      const client = await connect();

      const result = await client.callTool({ name: 'get_project', arguments: {} });

      expect(result.isError).toBeFalsy();
      expect(result.structuredContent).toMatchObject({ project: { id: blog.id } });
    });

    it('uses the requested project', async () => {
      findByKeyHash.mockResolvedValue(organizationKey({ allProjects: true }));
      const client = await connect();

      const result = await client.callTool({ name: 'get_project', arguments: { projectId: blog.id } });

      expect(result.structuredContent).toMatchObject({ project: { id: blog.id } });
    });

    it("doesn't reveal projects the credentials don't cover", async () => {
      findByKeyHash.mockResolvedValue(organizationKey({ projectIds: [shop.id] }));
      const client = await connect();

      const result = await client.callTool({ name: 'get_project', arguments: { projectId: blog.id } });

      expect(result.isError).toBe(true);
      expect(textOf(result)).toContain('No project with this projectId is available');
      expect(textOf(result)).not.toContain('Blog');
    });
  });

  describe('plan limits', () => {
    it('explain the plan limit and link to the billing settings', async () => {
      const client = await connect();

      const result = await client.callTool({
        name: 'list_filter_values',
        arguments: { dateRange: '1year', fields: ['country'] },
      });

      expect(result.isError).toBe(true);
      const text = textOf(result);
      expect(text).toContain('Vemetric plan (Free) only includes data from the last 30 days');
      expect(text).toContain('/o/org_1?orgSettings=billing');
      // No pricing dialog or call to upgrade: the app directories don't allow promoting plans
      expect(text).not.toContain('pricingDialog');
      expect(text).not.toMatch(/upgrade/i);
      expect(getFilterableData).not.toHaveBeenCalled();
    });

    it('name the requested start date of a custom period', async () => {
      const client = await connect();

      const result = await client.callTool({
        name: 'list_filter_values',
        arguments: { dateRange: ['2025-01-01', '2025-01-31'], fields: ['country'] },
      });

      expect(textOf(result)).toContain('The requested period starts 2025-01-01');
    });
  });

  describe('rate limiting', () => {
    it("counts tool calls against the project's MCP bucket", async () => {
      const client = await connect();

      await client.callTool({ name: 'get_project', arguments: {} });

      expect(evalMock).toHaveBeenCalledTimes(1);
      expect(evalMock).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({ keys: ['ratelimit:mcp:100'] }),
      );
    });

    it('counts failed project lookups against the bucket of the key', async () => {
      findByKeyHash.mockResolvedValue(organizationKey({ projectIds: [shop.id] }));
      const client = await connect();

      await client.callTool({ name: 'get_project', arguments: { projectId: blog.id } });

      expect(evalMock).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({ keys: ['ratelimit:mcp:key:key_org'] }),
      );
    });

    it('returns a tool error that says how long to wait', async () => {
      evalMock.mockResolvedValue([101, 42]);
      const client = await connect();

      const result = await client.callTool({ name: 'get_project', arguments: {} });

      expect(result.isError).toBe(true);
      expect(textOf(result)).toContain('Try again in 42 seconds');
    });

    it("doesn't count requests that aren't tool calls", async () => {
      const client = await connect();

      await client.listTools();
      await client.listPrompts();

      expect(evalMock).not.toHaveBeenCalled();
    });
  });

  describe('OAuth', () => {
    const OAUTH_TOKEN = 'vmat_abcdefghijklmnopqrstuvwxyz0123456789';
    const news = project('300', 'News', 'org_2');
    const findAccessToken = findAccessTokenMock as Mock;
    const findConnection = findConnectionMock as Mock;
    const getUserOrganizationsWithProjects = getUserOrganizationsWithProjectsMock as Mock;
    const findOrganizationById = findOrganizationByIdMock as Mock;

    function accessToken(overrides: Record<string, unknown> = {}) {
      return {
        userId: 'user_1',
        clientId: 'client_1',
        revoked: null,
        expiresAt: new Date(Date.now() + 60 * 60 * 1000),
        resources: [getMcpUrl()],
        scopes: ['analytics:read', 'offline_access'],
        oauthclient: { clientId: 'client_1', name: 'Claude', disabled: false },
        session: null,
        ...overrides,
      };
    }

    function connection(overrides: Record<string, unknown> = {}) {
      return {
        id: 'conn_1',
        userId: 'user_1',
        clientId: 'client_1',
        allOrganizations: false,
        organizations: [] as Array<{ organizationId: string }>,
        projects: [] as Array<{ projectId: string }>,
        ...overrides,
      };
    }

    function postWithoutClient(authorization?: string) {
      return app.request('/mcp', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
          ...(authorization ? { Authorization: authorization } : {}),
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      });
    }

    beforeEach(() => {
      findAccessToken.mockResolvedValue(accessToken());
      findConnection.mockResolvedValue(
        connection({ projects: [{ projectId: blog.id }], organizations: [{ organizationId: 'org_2' }] }),
      );
      // The user can access Shop and Blog in org_1 and News in org_2.
      getUserOrganizationsWithProjects.mockResolvedValue([
        { organization: { id: 'org_1', project: [shop, blog] } },
        { organization: { id: 'org_2', project: [news] } },
      ]);
      findOrganizationById.mockImplementation(async (id: string) => ({
        id,
        customPlanEvents: null,
        billingInfo: null,
      }));
    });

    it('points requests without credentials to the OAuth discovery, without an error', async () => {
      const response = await postWithoutClient();

      expect(response.status).toBe(401);
      const challenge = response.headers.get('WWW-Authenticate');
      expect(challenge).toContain(
        `resource_metadata="${new URL(getMcpUrl()).origin}/.well-known/oauth-protected-resource/mcp"`,
      );
      // offline_access, so generic clients get a refresh token instead of reconnecting every hour
      expect(challenge).toContain('scope="analytics:read offline_access"');
      expect(challenge).not.toContain('error=');
    });

    it('rejects unknown access tokens with invalid_token', async () => {
      findAccessToken.mockResolvedValue(null);

      const response = await postWithoutClient(`Bearer ${OAUTH_TOKEN}`);

      expect(response.status).toBe(401);
      expect(response.headers.get('WWW-Authenticate')).toContain('error="invalid_token"');
      expect(findByKeyHash).not.toHaveBeenCalled();
    });

    it('looks the token up by the hash the OAuth provider stores', async () => {
      await connect({ token: OAUTH_TOKEN });

      const hash = createHash('sha256').update(OAUTH_TOKEN.slice('vmat_'.length)).digest('base64url');
      expect(findAccessToken).toHaveBeenCalledWith(hash);
    });

    it('rejects tokens without the analytics scope with 403 insufficient_scope', async () => {
      findAccessToken.mockResolvedValue(accessToken({ scopes: ['offline_access'] }));

      const response = await postWithoutClient(`Bearer ${OAUTH_TOKEN}`);

      expect(response.status).toBe(403);
      expect(response.headers.get('WWW-Authenticate')).toContain('error="insufficient_scope"');
    });

    it('lists only the shared projects the user can access, with a hint where to share more', async () => {
      const client = await connect({ token: OAUTH_TOKEN });

      const result = await client.callTool({ name: 'list_projects', arguments: {} });

      expect(result.structuredContent).toEqual({
        projects: [
          { id: blog.id, name: 'Blog', domain: 'blog.example.com' },
          { id: news.id, name: 'News', domain: 'news.example.com' },
        ],
        sharing: expect.stringContaining('/?settings=apps'),
      });
    });

    it("doesn't share projects the user can no longer access", async () => {
      findConnection.mockResolvedValue(connection({ allOrganizations: true }));
      getUserOrganizationsWithProjects.mockResolvedValue([{ organization: { id: 'org_1', project: [shop] } }]);
      const client = await connect({ token: OAUTH_TOKEN });

      const result = await client.callTool({ name: 'list_projects', arguments: {} });

      expect(result.structuredContent).toMatchObject({ projects: [{ id: shop.id }] });
    });

    it('rejects projects that are not shared and links to the connected apps settings', async () => {
      const client = await connect({ token: OAUTH_TOKEN });

      const result = await client.callTool({ name: 'get_project', arguments: { projectId: shop.id } });

      expect(result.isError).toBe(true);
      expect(textOf(result)).toContain('No project with this projectId is shared with this app');
      expect(textOf(result)).toContain('/?settings=apps');
      expect(evalMock).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({ keys: ['ratelimit:mcp:oauth:conn_1'] }),
      );
    });

    it("applies the plan of the project's organization", async () => {
      const client = await connect({ token: OAUTH_TOKEN });

      const result = await client.callTool({
        name: 'list_filter_values',
        arguments: { projectId: news.id, dateRange: '1year', fields: ['country'] },
      });

      expect(findOrganizationById).toHaveBeenCalledWith('org_2');
      expect(textOf(result)).toContain('/o/org_2?orgSettings=billing');
    });

    it('rejects tokens of a connection the user removed', async () => {
      findConnection.mockResolvedValue(null);

      const response = await postWithoutClient(`Bearer ${OAUTH_TOKEN}`);

      expect(response.status).toBe(401);
      expect(response.headers.get('WWW-Authenticate')).toContain('error="invalid_token"');
    });
  });

  describe('prompts', () => {
    it('lists the prompts and fills in their arguments', async () => {
      const client = await connect();

      const { prompts } = await client.listPrompts();
      const result = await client.getPrompt({ name: 'period_report', arguments: { period: 'week' } });

      expect(prompts.map((prompt) => prompt.name)).toEqual([
        'period_report',
        'investigate_change',
        'funnel_analysis',
        'conversion_sources',
        'user_journey',
      ]);
      const [message] = result.messages;
      expect(message.role).toBe('user');
      expect(message.content).toMatchObject({ type: 'text', text: expect.stringContaining('for the last week') });
    });
  });
});
