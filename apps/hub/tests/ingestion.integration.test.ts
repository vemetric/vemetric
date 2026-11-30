import { createHash } from 'node:crypto';
import { EventNames } from '@vemetric/common/event';
import type { FunnelStep } from '@vemetric/common/funnel';
import type { Queue, Worker } from 'bullmq';
import {
  clickhouseClient,
  clickhouseDevice,
  clickhouseEvent,
  clickhouseSession,
  clickhouseUser,
  EVENT_FINAL_TABLE_NAME,
  EVENT_TABLE_NAME,
} from 'clickhouse';
import { dbFunnel, generateUserId, prismaClient } from 'database';
import Redis from 'ioredis';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSessionBuffer, flushUserBuffer, closeStateRedis } from '../../worker/src/ingestion';

vi.mock('@vemetric/common/request-ip', () => ({
  getClientIp: () => '127.0.0.1',
}));

const TEST_USER_AGENT = 'VemetricIntegrationTests/1.0';

type ProjectContext = {
  projectId: string;
  organizationId: string;
  token: string;
  domain: string;
};

type HubRuntime = {
  fetch: (request: Request) => Promise<Response>;
  workers: Worker[];
  queues: Array<Queue>;
  redis: Redis;
};

let runtime: HubRuntime | null = null;
let projectSequence = 0;

function getTestRedisUrl() {
  const redisUrl = process.env.REDIS_URL;
  if (!redisUrl) {
    throw new Error('REDIS_URL must be set for hub integration tests.');
  }

  return `${redisUrl.replace(/\/$/, '')}/15`;
}

function nextProjectContext(): ProjectContext {
  projectSequence += 1;
  const projectId = `9910000000000${String(projectSequence).padStart(3, '0')}`;
  return {
    projectId,
    organizationId: `ingestion-test-org-${projectId}`,
    token: `ingestion-token-${projectId}`,
    domain: `ingestion-${projectId}.example.com`,
  };
}

async function waitFor(description: string, predicate: () => Promise<boolean>, timeoutMs = 10000, intervalMs = 100) {
  const startedAt = Date.now();
  let lastError: unknown;

  while (Date.now() - startedAt < timeoutMs) {
    try {
      await flushSessionBuffer();
      await flushUserBuffer();
      if (await predicate()) {
        return;
      }
    } catch (error) {
      lastError = error;
    }

    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }

  if (lastError instanceof Error) {
    throw new Error(`${description} failed: ${lastError.message}`);
  }

  throw new Error(`Timed out waiting for ${description}`);
}

async function waitForStable(
  description: string,
  predicate: () => Promise<boolean>,
  timeoutMs = 10000,
  intervalMs = 250,
  requiredSuccesses = 3,
) {
  let successes = 0;

  await waitFor(
    description,
    async () => {
      if (await predicate()) {
        successes += 1;
      } else {
        successes = 0;
      }

      return successes >= requiredSuccesses;
    },
    timeoutMs,
    intervalMs,
  );
}

async function createProject(context: ProjectContext) {
  await cleanupClickHouse(context.projectId);
  await prismaClient.userIdentificationMap.deleteMany({ where: { projectId: context.projectId } });
  await prismaClient.project.deleteMany({ where: { id: context.projectId } });
  await prismaClient.organization.deleteMany({ where: { id: context.organizationId } });

  await prismaClient.organization.create({
    data: {
      id: context.organizationId,
      name: `Ingestion Test ${context.projectId}`,
    },
  });

  await prismaClient.project.create({
    data: {
      id: context.projectId,
      organizationId: context.organizationId,
      name: `Ingestion Test ${context.projectId}`,
      domain: context.domain,
      token: context.token,
    },
  });
}

async function cleanupProject(context: ProjectContext) {
  await waitForQueuesIdle(30000);
  await prismaClient.userIdentificationMap.deleteMany({ where: { projectId: context.projectId } });
  await prismaClient.project.deleteMany({ where: { id: context.projectId } });
  await prismaClient.organization.deleteMany({ where: { id: context.organizationId } });
  await cleanupClickHouse(context.projectId);
}

async function cleanupClickHouse(projectId: string) {
  for (const table of [EVENT_TABLE_NAME, 'user', 'session_v3', 'device_v2']) {
    await clickhouseClient.command({
      query: `ALTER TABLE ${table} DELETE WHERE projectId = {projectId:UInt64} SETTINGS mutations_sync = 2`,
      query_params: { projectId },
    });
  }
}

async function flushRedis() {
  if (!runtime) {
    throw new Error('Test runtime not initialized');
  }

  await runtime.redis.flushdb();
}

// Ends the hub's current sessions of a project, as 30 minutes without activity would.
async function expireHubSessions(projectId: string) {
  const keys = await runtime!.redis.keys(`sessionid:${projectId}:*`);
  if (keys.length) await runtime!.redis.del(...keys);
}

async function optimizeEvents() {
  await clickhouseClient.command({ query: `OPTIMIZE TABLE ${EVENT_FINAL_TABLE_NAME}` });
}

async function waitForQueuesIdle(timeoutMs = 10000) {
  if (!runtime) {
    throw new Error('Test runtime not initialized');
  }

  await waitFor(
    'queues to become idle',
    async () => {
      const counts = await Promise.all(
        runtime!.queues.map((queue) => queue.getJobCounts('waiting', 'active', 'delayed', 'prioritized', 'paused')),
      );

      if (!counts.every((count) => Object.values(count).every((value) => value === 0))) return false;
      await flushSessionBuffer();
      await flushUserBuffer();
      const dirty = await Promise.all([
        runtime!.redis.zcard('vm:{session-state}:dirty'),
        runtime!.redis.zcard('vm:{user-state}:dirty'),
      ]);
      return dirty.every((count) => count === 0);
    },
    timeoutMs,
  );
}

function buildHeaders(project: ProjectContext, headers: Record<string, string> = {}): Headers {
  return new Headers({
    'content-type': 'application/json',
    token: project.token,
    'allow-cookies': 'false',
    'user-agent': TEST_USER_AGENT,
    'v-sdk': 'integration-test',
    ...headers,
  });
}

async function requestHub(
  path: '/e' | '/i',
  project: ProjectContext,
  body: Record<string, unknown>,
  headers: Record<string, string> = {},
) {
  if (!runtime) {
    throw new Error('Test runtime not initialized');
  }

  return runtime.fetch(
    new Request(`http://hub.test${path}`, {
      method: 'POST',
      headers: buildHeaders(project, headers),
      body: JSON.stringify(body),
    }),
  );
}

async function ingestPageView(
  project: ProjectContext,
  props: {
    url: string;
    identifier?: string;
    displayName?: string;
    userAgent?: string;
    contextId?: string;
    headers?: Record<string, string>;
  },
) {
  const response = await requestHub(
    '/e',
    project,
    {
      name: EventNames.PageView,
      url: props.url,
      identifier: props.identifier,
      displayName: props.displayName,
      contextId: props.contextId,
    },
    { ...(props.userAgent ? { 'user-agent': props.userAgent } : {}), ...props.headers },
  );

  expect(response.status).toBe(200);
}

// a browser's cookies for the hub, shared by all projects that send to it
type CookieJar = Map<string, string>;

async function ingestCookiePageView(project: ProjectContext, jar: CookieJar, path: string) {
  const cookie = [...jar].map(([name, value]) => `${name}=${value}`).join('; ');
  const response = await requestHub(
    '/e',
    project,
    { name: EventNames.PageView, url: `https://${project.domain}${path}` },
    { 'allow-cookies': 'true', ...(cookie ? { cookie } : {}) },
  );

  expect(response.status).toBe(200);

  for (const setCookie of response.headers.getSetCookie()) {
    const [pair] = setCookie.split(';');
    const separatorIndex = pair.indexOf('=');
    const name = pair.slice(0, separatorIndex);
    if (setCookie.includes('Max-Age=0')) {
      jar.delete(name);
    } else {
      jar.set(name, pair.slice(separatorIndex + 1));
    }
  }
}

async function getEventCountsByUser(project: ProjectContext) {
  const users = await clickhouseEvent.queryUsers({
    projectId: BigInt(project.projectId),
    filterQueries: '',
    ...getQueryRange(),
  });

  const counts = new Map<string, number>();
  for (const user of users) {
    const events = await clickhouseEvent.findByUserId(BigInt(project.projectId), user.id);
    counts.set(String(user.id), events.length);
  }
  return counts;
}

async function ingestEvent(
  project: ProjectContext,
  props: {
    name: string;
    url: string;
    identifier?: string;
    displayName?: string;
    contextId?: string;
    customData?: Record<string, unknown>;
  },
) {
  const response = await requestHub('/e', project, {
    name: props.name,
    url: props.url,
    identifier: props.identifier,
    displayName: props.displayName,
    contextId: props.contextId,
    customData: props.customData,
  });

  expect(response.status).toBe(200);
}

async function identifyUser(
  project: ProjectContext,
  identifier: string,
  displayName = identifier,
  headers: Record<string, string> = {},
) {
  const response = await requestHub(
    '/i',
    project,
    {
      identifier,
      displayName,
    },
    headers,
  );

  expect(response.status).toBe(200);
}

async function ingestBeaconPageView(
  project: ProjectContext,
  props: {
    url: string;
    allowCookies: boolean;
    cookieUserId: bigint;
    userAgent: string;
    contextId: string;
  },
) {
  if (!runtime) {
    throw new Error('Test runtime not initialized');
  }

  // beacon requests can't set custom headers, so the SDK sends Token and Allow-Cookies in the body
  const response = await runtime.fetch(
    new Request('http://hub.test/e', {
      method: 'POST',
      headers: new Headers({
        'content-type': 'application/json',
        'user-agent': props.userAgent,
        cookie: userIdCookie(project, props.cookieUserId),
      }),
      body: JSON.stringify({
        Token: project.token,
        'Allow-Cookies': String(props.allowCookies),
        'V-SDK': 'integration-test',
        name: EventNames.PageView,
        url: props.url,
        contextId: props.contextId,
      }),
    }),
  );

  expect(response.status).toBe(200);
}

// the hub's per-project user id cookie (see getUserIdCookieName in src/utils/cookie.ts)
function userIdCookie(project: ProjectContext, userId: bigint) {
  const projectHash = createHash('sha256').update(project.projectId).digest('hex').slice(0, 10);
  return `__Host-vuid_${projectHash}=${userId}`;
}

function cookieHeaders(project: ProjectContext, cookieUserId: bigint, allowCookies: boolean) {
  return { cookie: userIdCookie(project, cookieUserId), 'allow-cookies': String(allowCookies) };
}

async function queryProjectUsers(project: ProjectContext) {
  return clickhouseEvent.queryUsers({
    projectId: BigInt(project.projectId),
    filterQueries: '',
    ...getQueryRange(),
  });
}

function getQueryRange() {
  const endDate = new Date(Date.now() + 60_000);
  const startDate = new Date(Date.now() - 24 * 60 * 60 * 1000);
  return { startDate, endDate };
}

async function expectActiveUserMetrics(projectId: string, expectedUsers: number) {
  const { startDate, endDate } = getQueryRange();
  const [activeUsers, activeUserTimeSeries] = await Promise.all([
    clickhouseEvent.getActiveUsers(BigInt(projectId), { startDate, endDate }),
    clickhouseEvent.getActiveUserTimeSeries(BigInt(projectId), {
      timeSpan: '24hrs',
      startDate,
      endDate,
      filterQueries: '',
    }),
  ]);

  expect(activeUsers).toBe(expectedUsers);
  expect(activeUserTimeSeries).not.toBeNull();
  expect(activeUserTimeSeries?.reduce((max, row) => Math.max(max, row.count), 0)).toBe(expectedUsers);
}

describe.sequential('hub ingestion integration', () => {
  beforeAll(async () => {
    const testRedisUrl = getTestRedisUrl();
    process.env.REDIS_URL = testRedisUrl;
    vi.stubGlobal('Bun', {
      readableStreamToText: async (stream: ReadableStream) => await new Response(stream).text(),
    });

    const redis = new Redis(testRedisUrl);
    await redis.flushdb();

    const [
      hubModule,
      workerModule,
      eventQueueModule,
      sessionQueueModule,
      deviceQueueModule,
      createUserQueueModule,
      updateUserQueueModule,
      enrichUserQueueModule,
      mergeUserQueueModule,
    ] = await Promise.all([
      import('../src/app'),
      import('../../worker/src/workers/event-worker').then(async (eventWorkerModule) => ({
        initEventWorker: eventWorkerModule.initEventWorker,
        initSessionWorker: (await import('../../worker/src/workers/session-worker')).initSessionWorker,
        initDeviceWorker: (await import('../../worker/src/workers/device-worker')).initDeviceWorker,
        initCreateUserWorker: (await import('../../worker/src/workers/create-user-worker')).initCreateUserWorker,
        initUpdateUserWorker: (await import('../../worker/src/workers/update-user-worker')).initUpdateUserWorker,
        initEnrichUserWorker: (await import('../../worker/src/workers/enrich-user-worker')).initEnrichUserWorker,
        initMergeUserWorker: (await import('../../worker/src/workers/merge-user-worker')).initMergeUserWorker,
      })),
      import('@vemetric/queues/event-queue'),
      import('@vemetric/queues/session-queue'),
      import('@vemetric/queues/create-device-queue'),
      import('@vemetric/queues/create-user-queue'),
      import('@vemetric/queues/update-user-queue'),
      import('@vemetric/queues/enrich-user-queue'),
      import('@vemetric/queues/merge-user-queue'),
    ]);

    const workers = await Promise.all([
      workerModule.initEventWorker(),
      workerModule.initSessionWorker(),
      workerModule.initDeviceWorker(),
      workerModule.initCreateUserWorker(),
      workerModule.initUpdateUserWorker(),
      workerModule.initEnrichUserWorker(),
      workerModule.initMergeUserWorker(),
    ]);

    runtime = {
      fetch: async (request: Request) => await hubModule.app.fetch(request),
      workers,
      redis,
      queues: [
        eventQueueModule.eventQueue,
        sessionQueueModule.sessionQueue,
        deviceQueueModule.createDeviceQueue,
        createUserQueueModule.createUserQueue,
        updateUserQueueModule.updateUserQueue,
        enrichUserQueueModule.enrichUserQueue,
        mergeUserQueueModule.mergeUserQueue,
      ],
    };
  }, 30000);

  beforeEach(async () => {
    await waitForQueuesIdle();
    await flushRedis();
  });

  afterAll(async () => {
    if (!runtime) {
      vi.unstubAllGlobals();
      return;
    }

    await waitForQueuesIdle();
    await flushRedis();
    await Promise.all(runtime.workers.map((worker) => worker.close()));
    await runtime.redis.quit();
    await closeStateRedis();
    await prismaClient.$disconnect();
    vi.unstubAllGlobals();
  });

  it('ingests anonymous pageviews and creates session/device state', async () => {
    const project = nextProjectContext();
    await createProject(project);

    try {
      await ingestPageView(project, {
        url: `https://${project.domain}/pricing`,
        contextId: 'anon-pageview',
      });

      await waitFor('anonymous event ingestion', async () => {
        const users = await clickhouseEvent.queryUsers({
          projectId: BigInt(project.projectId),
          filterQueries: '',
          ...getQueryRange(),
        });
        return users.length === 1;
      });

      const users = await clickhouseEvent.queryUsers({
        projectId: BigInt(project.projectId),
        filterQueries: '',
        ...getQueryRange(),
      });

      expect(users).toHaveLength(1);
      const anonymousUserId = users[0].id;

      await waitForQueuesIdle();
      const [events, sessions, devices] = await Promise.all([
        clickhouseEvent.getLatestEventsByUserId({
          projectId: BigInt(project.projectId),
          userId: anonymousUserId,
          limit: 10,
          ...getQueryRange(),
        }),
        clickhouseSession.findByUserId(BigInt(project.projectId), anonymousUserId),
        clickhouseDevice.findByUserId(BigInt(project.projectId), anonymousUserId),
      ]);

      expect(events).toHaveLength(1);
      expect(Boolean(events[0].isPageView)).toBe(true);
      expect(events[0].pathname).toBe('/pricing');
      expect(events[0].userIdentifier).toBe('');
      expect(sessions).toHaveLength(1);
      expect(devices).toHaveLength(1);
      await expectActiveUserMetrics(project.projectId, 1);
    } finally {
      await cleanupProject(project);
    }
  });

  it('ingests identified pageviews under the mapped user and persists the user record', async () => {
    const project = nextProjectContext();
    await createProject(project);

    try {
      await identifyUser(project, 'identified-user', 'Identified User');
      await ingestPageView(project, {
        url: `https://${project.domain}/dashboard`,
        identifier: 'identified-user',
        displayName: 'Identified User',
        contextId: 'identified-pageview',
      });

      await waitFor('identified user record and pageview', async () => {
        const user = await clickhouseUser.findByIdentifier(BigInt(project.projectId), 'identified-user');
        if (!user) {
          return false;
        }

        const events = await clickhouseEvent.findByUserId(BigInt(project.projectId), user.id);
        return events.some((event) => event.pathname === '/dashboard');
      });

      const identifiedUser = await clickhouseUser.findByIdentifier(BigInt(project.projectId), 'identified-user');
      expect(identifiedUser).not.toBeNull();

      const events = await clickhouseEvent.getLatestEventsByUserId({
        projectId: BigInt(project.projectId),
        userId: identifiedUser!.id,
        limit: 10,
        ...getQueryRange(),
      });

      expect(events).toHaveLength(1);
      expect(events[0].pathname).toBe('/dashboard');
      expect(events[0].userIdentifier).toBe('identified-user');
      expect(events[0].userDisplayName).toBe('Identified User');
      await expectActiveUserMetrics(project.projectId, 1);
    } finally {
      await cleanupProject(project);
    }
  });

  it('merges anonymous traffic into an existing identified user', async () => {
    const project = nextProjectContext();
    await createProject(project);
    const anonymousUserAgent = `${TEST_USER_AGENT} anonymous`;

    try {
      await identifyUser(project, 'merge-user@example.com', 'Merge User');
      await ingestPageView(project, {
        url: `https://${project.domain}/account`,
        identifier: 'merge-user@example.com',
        displayName: 'Merge User',
        contextId: 'identified-before-merge',
      });

      await waitFor('existing identified user before merge', async () => {
        const user = await clickhouseUser.findByIdentifier(BigInt(project.projectId), 'merge-user@example.com');
        return user !== null;
      });

      const existingUser = await clickhouseUser.findByIdentifier(BigInt(project.projectId), 'merge-user@example.com');
      expect(existingUser).not.toBeNull();

      await ingestPageView(project, {
        url: `https://${project.domain}/pricing`,
        userAgent: anonymousUserAgent,
        contextId: 'anonymous-before-merge',
      });

      await waitFor('anonymous user before merge', async () => {
        const users = await clickhouseEvent.queryUsers({
          projectId: BigInt(project.projectId),
          filterQueries: '',
          ...getQueryRange(),
        });

        return users.some((user) => user.id !== existingUser!.id);
      });

      const usersBeforeMerge = await clickhouseEvent.queryUsers({
        projectId: BigInt(project.projectId),
        filterQueries: '',
        ...getQueryRange(),
      });
      expect(usersBeforeMerge).toHaveLength(2);
      await expectActiveUserMetrics(project.projectId, 2);
      const anonymousUser = usersBeforeMerge.find((user) => user.id !== existingUser!.id);
      expect(anonymousUser).toBeDefined();

      await identifyUser(project, 'merge-user@example.com', 'Merge User', {
        'user-agent': anonymousUserAgent,
      });
      await waitForQueuesIdle(30000);

      await waitForStable('merged activity after identify', async () => {
        const users = await clickhouseEvent.queryUsers({
          projectId: BigInt(project.projectId),
          filterQueries: '',
          ...getQueryRange(),
        });
        const identifiedEvents = await clickhouseEvent.findByUserId(BigInt(project.projectId), existingUser!.id);
        const uniquePathnames = Array.from(new Set(identifiedEvents.map((event) => event.pathname))).sort();

        return (
          users.length === 1 && users[0].id === existingUser!.id && uniquePathnames.join('|') === '/account|/pricing'
        );
      });

      const [identifiedEvents, identifiedSessions, identifiedDevices] = await Promise.all([
        clickhouseEvent.findByUserId(BigInt(project.projectId), existingUser!.id),
        clickhouseSession.findByUserId(BigInt(project.projectId), existingUser!.id),
        clickhouseDevice.findByUserId(BigInt(project.projectId), existingUser!.id),
      ]);

      expect(Array.from(new Set(identifiedEvents.map((event) => event.pathname))).sort()).toEqual([
        '/account',
        '/pricing',
      ]);
      expect(identifiedSessions.length).toBeGreaterThan(0);
      expect(identifiedDevices.length).toBeGreaterThan(0);
      await optimizeEvents();
      await expectActiveUserMetrics(project.projectId, 1);
    } finally {
      await cleanupProject(project);
    }
  });

  it('gives a first-time identified visitor a new id and leaves a later visitor with the same hash anonymous', async () => {
    const project = nextProjectContext();
    await createProject(project);
    const projectId = BigInt(project.projectId);
    const sharedAgent = `${TEST_USER_AGENT} shared-computer`;

    try {
      await ingestPageView(project, { url: `https://${project.domain}/landing`, userAgent: sharedAgent });
      await waitForQueuesIdle();
      const [hashedUser] = await clickhouseEvent.queryUsers({ projectId, filterQueries: '', ...getQueryRange() });

      await identifyUser(project, 'first-login@example.com', 'First Login', { 'user-agent': sharedAgent });
      await ingestPageView(project, {
        url: `https://${project.domain}/dashboard`,
        identifier: 'first-login@example.com',
        displayName: 'First Login',
        userAgent: sharedAgent,
      });
      await waitForQueuesIdle(30000);

      // Another person on the same computer later the same day, after the first visit ended.
      await expireHubSessions(project.projectId);
      await ingestPageView(project, { url: `https://${project.domain}/blog`, userAgent: sharedAgent });
      await waitForQueuesIdle(30000);

      const user = await clickhouseUser.findByIdentifier(projectId, 'first-login@example.com');
      expect(user!.id).not.toBe(hashedUser!.id);
      await waitForStable('first login merged', async () => {
        const events = await clickhouseEvent.findByUserId(projectId, user!.id);
        return (
          events
            .map((event) => event.pathname)
            .sort()
            .join('|') === '/dashboard|/landing'
        );
      });
      const identifiedEvents = await clickhouseEvent.findByUserId(projectId, user!.id);
      expect(new Set(identifiedEvents.map((event) => event.userIdentifier))).toEqual(
        new Set(['first-login@example.com']),
      );
      expect((await clickhouseEvent.findByUserId(projectId, hashedUser!.id)).map((event) => event.pathname)).toEqual([
        '/blog',
      ]);
      expect(await clickhouseSession.findByUserId(projectId, user!.id)).toMatchObject([{ pathname: '/landing' }]);
      // The user's attribution comes from the visit before the login, not from the page after it.
      await waitForStable('first login attribution', async () => {
        const row = await clickhouseUser.findById(projectId, user!.id);
        return row?.pathname === '/landing';
      });
    } finally {
      await cleanupProject(project);
    }
  });

  it('does not share a session when a second visitor logs in on the same hash right after the first', async () => {
    const project = nextProjectContext();
    await createProject(project);
    const projectId = BigInt(project.projectId);
    const sharedAgent = `${TEST_USER_AGENT} account-switch`;

    try {
      await ingestPageView(project, { url: `https://${project.domain}/alice-landing`, userAgent: sharedAgent });
      await identifyUser(project, 'alice-switch@example.com', 'Alice', { 'user-agent': sharedAgent });
      await ingestPageView(project, {
        url: `https://${project.domain}/alice-app`,
        identifier: 'alice-switch@example.com',
        userAgent: sharedAgent,
      });
      await waitForQueuesIdle(30000);

      // Without waiting 30 minutes for the hub session to expire, another visitor (or switched account)
      // on the same IP+UA browses and logs in.
      await ingestPageView(project, { url: `https://${project.domain}/bob-landing`, userAgent: sharedAgent });
      await identifyUser(project, 'bob-switch@example.com', 'Bob', { 'user-agent': sharedAgent });
      await ingestPageView(project, {
        url: `https://${project.domain}/bob-app`,
        identifier: 'bob-switch@example.com',
        userAgent: sharedAgent,
      });
      await waitForQueuesIdle(30000);

      const aliceUser = (await clickhouseUser.findByIdentifier(projectId, 'alice-switch@example.com'))!;
      const bobUser = (await clickhouseUser.findByIdentifier(projectId, 'bob-switch@example.com'))!;
      await waitForStable('both accounts kept separate sessions', async () => {
        const aliceEvents = await clickhouseEvent.findByUserId(projectId, aliceUser.id);
        const bobEvents = await clickhouseEvent.findByUserId(projectId, bobUser.id);
        return (
          aliceEvents
            .map((e) => e.pathname)
            .sort()
            .join('|') === '/alice-app|/alice-landing' &&
          bobEvents
            .map((e) => e.pathname)
            .sort()
            .join('|') === '/bob-app|/bob-landing'
        );
      });
      const aliceSessions = await clickhouseSession.findByUserId(projectId, aliceUser.id);
      const bobSessions = await clickhouseSession.findByUserId(projectId, bobUser.id);
      expect(aliceSessions).toHaveLength(1);
      expect(bobSessions).toHaveLength(1);
      expect(bobSessions[0]!.id).not.toBe(aliceSessions[0]!.id);
    } finally {
      await cleanupProject(project);
    }
  });

  it('keeps an anonymous visit in one session when the visitor logs into an existing user', async () => {
    const project = nextProjectContext();
    await createProject(project);
    const projectId = BigInt(project.projectId);
    const visitorAgent = `${TEST_USER_AGENT} login`;

    try {
      // An existing user without an active session.
      await identifyUser(project, 'login-user@example.com', 'Login User');
      await waitForQueuesIdle(30000);
      const existingUser = (await clickhouseUser.findByIdentifier(projectId, 'login-user@example.com'))!;

      const landing = await requestHub(
        '/e',
        project,
        { name: EventNames.PageView, url: `https://${project.domain}/landing` },
        { 'user-agent': visitorAgent, 'v-referrer': 'https://www.google.com/' },
      );
      expect(landing.status).toBe(200);
      await ingestPageView(project, { url: `https://${project.domain}/pricing`, userAgent: visitorAgent });
      await waitForQueuesIdle();

      await identifyUser(project, 'login-user@example.com', 'Login User', { 'user-agent': visitorAgent });
      await ingestPageView(project, {
        url: `https://${project.domain}/account`,
        identifier: 'login-user@example.com',
        userAgent: visitorAgent,
      });
      await waitForQueuesIdle(30000);

      await waitForStable('login visit merged into one session', async () => {
        const events = await clickhouseEvent.findByUserId(projectId, existingUser.id);
        return events.length === 3 && new Set(events.map((event) => event.sessionId)).size === 1;
      });
      const sessions = await clickhouseSession.findByUserId(projectId, existingUser.id);
      expect(sessions).toHaveLength(1);
      expect(sessions[0]).toMatchObject({
        pathname: '/landing',
        referrer: 'Google',
        userIdentifier: 'login-user@example.com',
      });
    } finally {
      await cleanupProject(project);
    }
  });

  it('merges the anonymous activity of concurrent identifies for the same identifier', async () => {
    const project = nextProjectContext();
    await createProject(project);
    const projectId = BigInt(project.projectId);

    try {
      await ingestPageView(project, { url: `https://${project.domain}/phone`, userAgent: `${TEST_USER_AGENT} phone` });
      await ingestPageView(project, {
        url: `https://${project.domain}/laptop`,
        userAgent: `${TEST_USER_AGENT} laptop`,
      });
      await waitForQueuesIdle();

      const responses = await Promise.all(
        ['phone', 'laptop'].map((device) =>
          requestHub(
            '/i',
            project,
            { identifier: 'parallel@example.com', displayName: 'Parallel' },
            { 'user-agent': `${TEST_USER_AGENT} ${device}` },
          ),
        ),
      );
      expect(responses.map((response) => response.status)).toEqual([200, 200]);
      await waitForQueuesIdle(30000);

      const user = await clickhouseUser.findByIdentifier(projectId, 'parallel@example.com');
      await waitForStable('both devices merged', async () => {
        const users = await clickhouseEvent.queryUsers({ projectId, filterQueries: '', ...getQueryRange() });
        return users.length === 1 && users[0]!.id === user!.id;
      });
    } finally {
      await cleanupProject(project);
    }
  });

  it('handles a concurrent backend auto-identify and browser identify without dropping the merge', async () => {
    const project = nextProjectContext();
    await createProject(project);
    const projectId = BigInt(project.projectId);
    const browserAgent = `${TEST_USER_AGENT} signup-browser`;

    try {
      await ingestPageView(project, { url: `https://${project.domain}/pricing`, userAgent: browserAgent });
      await waitForQueuesIdle();

      const [backendResponse, browserResponse] = await Promise.all([
        requestHub('/e', project, {
          name: 'AccountCreated',
          url: `https://${project.domain}/signup`,
          userIdentifier: 'signup-race@example.com',
          displayName: 'Signup Race',
        }),
        requestHub(
          '/i',
          project,
          { identifier: 'signup-race@example.com', displayName: 'Signup Race' },
          { 'user-agent': browserAgent },
        ),
      ]);
      expect(backendResponse.status).toBe(200);
      expect(browserResponse.status).toBe(200);
      await waitForQueuesIdle(30000);

      const user = await clickhouseUser.findByIdentifier(projectId, 'signup-race@example.com');
      expect(user).not.toBeNull();
      await waitForStable('backend event and browser visit belong to the same user', async () => {
        const users = await clickhouseEvent.queryUsers({ projectId, filterQueries: '', ...getQueryRange() });
        const events = await clickhouseEvent.findByUserId(projectId, user!.id);
        return (
          users.length === 1 &&
          users[0]!.id === user!.id &&
          events.some((event) => event.pathname === '/pricing') &&
          events.some((event) => event.name === 'AccountCreated')
        );
      });
    } finally {
      await cleanupProject(project);
    }
  });

  it('merges the hashed id when cookies are allowed only for identify', async () => {
    const project = nextProjectContext();
    await createProject(project);
    const projectId = BigInt(project.projectId);

    try {
      await ingestPageView(project, { url: `https://${project.domain}/landing` });
      await waitForQueuesIdle();

      const identify = await requestHub(
        '/i',
        project,
        { identifier: 'cookie-login@example.com', displayName: 'Cookie Login' },
        { 'allow-cookies': 'true' },
      );
      expect(identify.status).toBe(200);
      const cookie = identify.headers.get('set-cookie')?.split(';')[0];
      expect(cookie).toMatch(/^__Host-vuid_[0-9a-f]{10}=\d+$/);

      await requestHub(
        '/e',
        project,
        { name: EventNames.PageView, url: `https://${project.domain}/dashboard` },
        { cookie: cookie! },
      );
      await waitForQueuesIdle(30000);

      const user = await clickhouseUser.findByIdentifier(projectId, 'cookie-login@example.com');
      await waitForStable('pre-login visit merged', async () => {
        const users = await clickhouseEvent.queryUsers({ projectId, filterQueries: '', ...getQueryRange() });
        return users.length === 1 && users[0]!.id === user!.id;
      });
    } finally {
      await cleanupProject(project);
    }
  });

  it('keeps a return visit in one session when cookies are allowed only for identify', async () => {
    const project = nextProjectContext();
    await createProject(project);
    const projectId = BigInt(project.projectId);

    try {
      // A first visit sets the cookie at identification.
      const first = await requestHub(
        '/i',
        project,
        { identifier: 'returning@example.com', displayName: 'Returning' },
        { 'allow-cookies': 'true' },
      );
      const cookie = first.headers.get('set-cookie')!.split(';')[0]!;
      await waitForQueuesIdle(30000);
      await expireHubSessions(project.projectId);
      const user = (await clickhouseUser.findByIdentifier(projectId, 'returning@example.com'))!;

      // The return visit starts with requests that do not use the cookie (like the hashed id
      // cookieless requests get), then identifies with it.
      const landing = await requestHub(
        '/e',
        project,
        { name: EventNames.PageView, url: `https://${project.domain}/landing` },
        { 'v-referrer': 'https://www.google.com/' },
      );
      expect(landing.status).toBe(200);
      await waitForQueuesIdle();
      const identify = await requestHub(
        '/i',
        project,
        { identifier: 'returning@example.com', displayName: 'Returning' },
        { 'allow-cookies': 'true', cookie },
      );
      expect(identify.status).toBe(200);
      await requestHub(
        '/e',
        project,
        { name: EventNames.PageView, url: `https://${project.domain}/dashboard`, identifier: 'returning@example.com' },
        { cookie },
      );
      await waitForQueuesIdle(30000);

      await waitForStable('return visit in one session', async () => {
        const users = await clickhouseEvent.queryUsers({ projectId, filterQueries: '', ...getQueryRange() });
        const events = await clickhouseEvent.findByUserId(projectId, user.id);
        return (
          users.length === 1 &&
          users[0]!.id === user.id &&
          events.length === 2 &&
          new Set(events.map((event) => event.sessionId)).size === 1
        );
      });
      expect(await clickhouseSession.findByUserId(projectId, user.id)).toMatchObject([
        { pathname: '/landing', referrer: 'Google' },
      ]);
    } finally {
      await cleanupProject(project);
    }
  });

  it('does not merge another visitor on the hashed id into a cookie user with a running visit', async () => {
    const project = nextProjectContext();
    await createProject(project);
    const projectId = BigInt(project.projectId);

    try {
      const first = await requestHub(
        '/i',
        project,
        { identifier: 'busy@example.com', displayName: 'Busy' },
        { 'allow-cookies': 'true' },
      );
      const cookie = first.headers.get('set-cookie')!.split(';')[0]!;
      await waitForQueuesIdle(30000);
      await expireHubSessions(project.projectId);
      const user = (await clickhouseUser.findByIdentifier(projectId, 'busy@example.com'))!;

      // The user is browsing with the cookie, while someone else with the same IP address and
      // browser browses without consent to cookies.
      await requestHub(
        '/e',
        project,
        { name: EventNames.PageView, url: `https://${project.domain}/dashboard` },
        { cookie, 'allow-cookies': 'true' },
      );
      await requestHub('/e', project, { name: EventNames.PageView, url: `https://${project.domain}/someone-else` });
      await waitForQueuesIdle();
      await requestHub(
        '/i',
        project,
        { identifier: 'busy@example.com', displayName: 'Busy' },
        { cookie, 'allow-cookies': 'true' },
      );
      await waitForQueuesIdle(30000);

      await waitForStable('other visitor stays anonymous', async () => {
        const users = await queryProjectUsers(project);
        return users.length === 2 && users.some((entry) => entry.id === user.id);
      });
      expect((await clickhouseEvent.findByUserId(projectId, user.id)).map((event) => event.pathname)).toEqual([
        '/dashboard',
      ]);
    } finally {
      await cleanupProject(project);
    }
  });

  it('does not create duplicate users when an already identified user sends more events', async () => {
    const project = nextProjectContext();
    await createProject(project);

    try {
      await identifyUser(project, 'stable-user', 'Stable User');

      await ingestPageView(project, {
        url: `https://${project.domain}/first`,
        identifier: 'stable-user',
        displayName: 'Stable User',
        contextId: 'stable-user-1',
      });
      await ingestEvent(project, {
        name: 'ClickedCTA',
        url: `https://${project.domain}/first`,
        identifier: 'stable-user',
        displayName: 'Stable User',
        contextId: 'stable-user-2',
      });

      await waitFor('stable user events', async () => {
        const user = await clickhouseUser.findByIdentifier(BigInt(project.projectId), 'stable-user');
        if (!user) {
          return false;
        }

        const events = await clickhouseEvent.findByUserId(BigInt(project.projectId), user.id);
        return events.length >= 2;
      });

      const stableUser = await clickhouseUser.findByIdentifier(BigInt(project.projectId), 'stable-user');
      expect(stableUser).not.toBeNull();

      const [users, events] = await Promise.all([
        clickhouseEvent.queryUsers({
          projectId: BigInt(project.projectId),
          filterQueries: '',
          ...getQueryRange(),
        }),
        clickhouseEvent.findByUserId(BigInt(project.projectId), stableUser!.id),
      ]);

      expect(users).toHaveLength(1);
      expect(events).toHaveLength(2);
      expect(events.some((event) => event.name === 'ClickedCTA')).toBe(true);
      await expectActiveUserMetrics(project.projectId, 1);
    } finally {
      await cleanupProject(project);
    }
  });

  it('prefers the no-cookie body identifier over fingerprint resolution on later events', async () => {
    const project = nextProjectContext();
    await createProject(project);

    try {
      await identifyUser(project, 'body-identifier-user', 'Body Identifier User');

      await ingestPageView(project, {
        url: `https://${project.domain}/settings`,
        identifier: 'body-identifier-user',
        displayName: 'Body Identifier User',
        userAgent: `${TEST_USER_AGENT} alternate`,
        contextId: 'body-identifier-pageview',
      });

      await waitFor('body identifier event ingestion', async () => {
        const user = await clickhouseUser.findByIdentifier(BigInt(project.projectId), 'body-identifier-user');
        if (!user) {
          return false;
        }

        const events = await clickhouseEvent.findByUserId(BigInt(project.projectId), user.id);
        return events.length >= 1;
      });

      const identifiedUser = await clickhouseUser.findByIdentifier(BigInt(project.projectId), 'body-identifier-user');
      const users = await clickhouseEvent.queryUsers({
        projectId: BigInt(project.projectId),
        filterQueries: '',
        ...getQueryRange(),
      });

      expect(users).toHaveLength(1);
      expect(users[0].id).toBe(identifiedUser!.id);
      await expectActiveUserMetrics(project.projectId, 1);
    } finally {
      await cleanupProject(project);
    }
  });

  it('ignores the user id cookie on requests that do not allow cookies', async () => {
    const project = nextProjectContext();
    await createProject(project);
    const cookieUserId = generateUserId();

    try {
      await ingestPageView(project, {
        url: `https://${project.domain}/with-cookie`,
        contextId: 'cookieless-with-cookie',
        headers: cookieHeaders(project, cookieUserId, false),
      });
      await ingestPageView(project, {
        url: `https://${project.domain}/without-cookie`,
        contextId: 'cookieless-without-cookie',
      });

      await waitFor('cookieless events under the hashed id', async () => {
        const users = await queryProjectUsers(project);
        if (users.length !== 1) {
          return false;
        }

        const events = await clickhouseEvent.findByUserId(BigInt(project.projectId), users[0].id);
        return events.length === 2;
      });

      const users = await queryProjectUsers(project);
      expect(users).toHaveLength(1);
      expect(users[0].id).not.toBe(cookieUserId);
      expect(await clickhouseEvent.findByUserId(BigInt(project.projectId), cookieUserId)).toHaveLength(0);
    } finally {
      await cleanupProject(project);
    }
  });

  it('prefers the mapped body identifier over the user id cookie', async () => {
    const project = nextProjectContext();
    await createProject(project);
    const cookieUserId = generateUserId();

    try {
      await identifyUser(project, 'cookie-identified-user', 'Cookie Identified User');
      await ingestPageView(project, {
        url: `https://${project.domain}/dashboard`,
        identifier: 'cookie-identified-user',
        displayName: 'Cookie Identified User',
        contextId: 'identifier-with-cookie',
        headers: cookieHeaders(project, cookieUserId, true),
      });

      await waitFor('identified event despite cookie', async () => {
        const user = await clickhouseUser.findByIdentifier(BigInt(project.projectId), 'cookie-identified-user');
        if (!user) {
          return false;
        }

        const events = await clickhouseEvent.findByUserId(BigInt(project.projectId), user.id);
        return events.length === 1;
      });

      const identifiedUser = await clickhouseUser.findByIdentifier(BigInt(project.projectId), 'cookie-identified-user');
      const users = await queryProjectUsers(project);
      expect(users).toHaveLength(1);
      expect(users[0].id).toBe(identifiedUser!.id);
      expect(identifiedUser!.id).not.toBe(cookieUserId);
      expect(await clickhouseEvent.findByUserId(BigInt(project.projectId), cookieUserId)).toHaveLength(0);
    } finally {
      await cleanupProject(project);
    }
  });

  it('uses the user id cookie on requests that allow cookies and carry no identifier', async () => {
    const project = nextProjectContext();
    await createProject(project);
    const cookieUserId = generateUserId();

    try {
      await ingestPageView(project, {
        url: `https://${project.domain}/pricing`,
        contextId: 'cookie-mode-anonymous',
        headers: cookieHeaders(project, cookieUserId, true),
      });

      await waitFor('event under the cookie id', async () => {
        const events = await clickhouseEvent.findByUserId(BigInt(project.projectId), cookieUserId);
        return events.length === 1;
      });

      const users = await queryProjectUsers(project);
      expect(users).toHaveLength(1);
      expect(users[0].id).toBe(cookieUserId);
    } finally {
      await cleanupProject(project);
    }
  });

  it('reads Allow-Cookies from the body of beacon requests', async () => {
    const project = nextProjectContext();
    await createProject(project);
    const allowedCookieUserId = generateUserId();
    const ignoredCookieUserId = generateUserId();

    try {
      await ingestBeaconPageView(project, {
        url: `https://${project.domain}/beacon-cookies-allowed`,
        allowCookies: true,
        cookieUserId: allowedCookieUserId,
        userAgent: `${TEST_USER_AGENT} beacon-allowed`,
        contextId: 'beacon-cookies-allowed',
      });
      await ingestBeaconPageView(project, {
        url: `https://${project.domain}/beacon-cookies-not-allowed`,
        allowCookies: false,
        cookieUserId: ignoredCookieUserId,
        userAgent: `${TEST_USER_AGENT} beacon-not-allowed`,
        contextId: 'beacon-cookies-not-allowed',
      });

      await waitFor('beacon events', async () => {
        const users = await queryProjectUsers(project);
        return users.length === 2;
      });

      const userIds = (await queryProjectUsers(project)).map((user) => user.id);
      expect(userIds).toContain(allowedCookieUserId);
      expect(userIds).not.toContain(ignoredCookieUserId);
    } finally {
      await cleanupProject(project);
    }
  });

  it('merges the hashed id of a cookieless visitor at identify even when a user id cookie is present', async () => {
    const project = nextProjectContext();
    await createProject(project);
    const cookieUserId = generateUserId();
    const visitorUserAgent = `${TEST_USER_AGENT} cookieless-identify`;

    try {
      await ingestPageView(project, {
        url: `https://${project.domain}/pricing`,
        userAgent: visitorUserAgent,
        contextId: 'cookieless-identify-anonymous',
        headers: cookieHeaders(project, cookieUserId, false),
      });

      await waitFor('anonymous visitor before identify', async () => {
        const users = await queryProjectUsers(project);
        return users.length === 1;
      });
      const [anonymousUser] = await queryProjectUsers(project);
      expect(anonymousUser.id).not.toBe(cookieUserId);

      await identifyUser(project, 'cookieless-identify-user', 'Cookieless Identify User', {
        'user-agent': visitorUserAgent,
        ...cookieHeaders(project, cookieUserId, false),
      });
      await waitForQueuesIdle(30000);

      await waitFor('identified user record', async () => {
        const user = await clickhouseUser.findByIdentifier(BigInt(project.projectId), 'cookieless-identify-user');
        return user !== null;
      });

      // The identified user gets a fresh id; the hashed id (not the cookie id) is merged into it.
      const identifiedUser = await clickhouseUser.findByIdentifier(
        BigInt(project.projectId),
        'cookieless-identify-user',
      );
      expect(identifiedUser!.id).not.toBe(anonymousUser.id);
      expect(identifiedUser!.id).not.toBe(cookieUserId);
      await waitForStable('hashed id merged', async () => {
        const users = await queryProjectUsers(project);
        return users.length === 1 && users[0].id === identifiedUser!.id;
      });
      const events = await clickhouseEvent.findByUserId(BigInt(project.projectId), identifiedUser!.id);
      expect(events.map((event) => event.pathname)).toEqual(['/pricing']);
    } finally {
      await cleanupProject(project);
    }
  });

  it('keeps a separate cookie user per project when projects share a cookie jar', async () => {
    const projectA = nextProjectContext();
    const projectB = nextProjectContext();
    await createProject(projectA);
    await createProject(projectB);

    try {
      const jar: CookieJar = new Map();
      await ingestCookiePageView(projectA, jar, '/a-1');
      await ingestCookiePageView(projectB, jar, '/b-1');
      await ingestCookiePageView(projectA, jar, '/a-2');
      await ingestCookiePageView(projectB, jar, '/b-2');

      const cookieNames = [...jar.keys()];
      expect(cookieNames).toHaveLength(2);
      expect(cookieNames.every((name) => name.startsWith('__Host-vuid_'))).toBe(true);

      await waitForStable('cookie events of both projects', async () => {
        const [countsA, countsB] = await Promise.all([getEventCountsByUser(projectA), getEventCountsByUser(projectB)]);
        return [...countsA.values()].join() === '2' && [...countsB.values()].join() === '2';
      });

      const [userA] = [...(await getEventCountsByUser(projectA)).keys()];
      const [userB] = [...(await getEventCountsByUser(projectB)).keys()];
      expect(userA).not.toBe(userB);
      expect([...jar.values()].sort()).toEqual([userA, userB].sort());
    } finally {
      await cleanupProject(projectA);
      await cleanupProject(projectB);
    }
  });

  it('deletes the legacy shared cookie without using its id', async () => {
    const project = nextProjectContext();
    await createProject(project);

    try {
      // a session that started before the per-project cookie existed
      await ingestPageView(project, { url: `https://${project.domain}/before`, contextId: 'legacy-session' });
      await waitFor('legacy session user', async () => (await getEventCountsByUser(project)).size === 1);
      const [legacyUserId] = [...(await getEventCountsByUser(project)).keys()];

      const jar: CookieJar = new Map([['_vuid', legacyUserId]]);
      await ingestCookiePageView(project, jar, '/after');
      expect(jar.has('_vuid')).toBe(false);

      await waitForStable('cookie event', async () => (await getEventCountsByUser(project)).size === 2);
      const cookieUserId = jar.get([...jar.keys()].find((name) => name.startsWith('__Host-vuid_'))!);
      expect(cookieUserId).toBeDefined();
      expect(cookieUserId).not.toBe(legacyUserId);
      expect((await getEventCountsByUser(project)).get(cookieUserId!)).toBe(1);
    } finally {
      await cleanupProject(project);
    }
  });

  it('deletes the legacy shared cookie for visitors from excluded IPs', async () => {
    const project = nextProjectContext();
    await createProject(project);
    await prismaClient.project.update({ where: { id: project.projectId }, data: { excludedIps: '127.0.0.1' } });

    try {
      const response = await requestHub(
        '/e',
        project,
        { name: EventNames.PageView, url: `https://${project.domain}/excluded` },
        { 'allow-cookies': 'true', cookie: '_vuid=123' },
      );

      expect(response.status).toBe(200);
      expect(response.headers.getSetCookie().some((cookie) => cookie.startsWith('_vuid=;'))).toBe(true);
      // the normal path would issue a per-project cookie, so its absence shows the request was dropped as excluded
      expect(response.headers.getSetCookie().some((cookie) => cookie.startsWith('__Host-vuid_'))).toBe(false);
    } finally {
      await cleanupProject(project);
    }
  });

  it('exposes ingested data through active-users, user-list, latest-events, and filterable-data queries', async () => {
    const project = nextProjectContext();
    await createProject(project);

    try {
      await identifyUser(project, 'query-user', 'Query User');
      await ingestPageView(project, {
        url: `https://${project.domain}/pricing`,
        identifier: 'query-user',
        displayName: 'Query User',
        contextId: 'query-pageview',
      });
      await ingestEvent(project, {
        name: 'SignupClicked',
        url: `https://${project.domain}/pricing`,
        identifier: 'query-user',
        displayName: 'Query User',
        contextId: 'query-event',
        customData: { plan: 'pro' },
      });

      await waitFor('query validation data', async () => {
        const user = await clickhouseUser.findByIdentifier(BigInt(project.projectId), 'query-user');
        if (!user) {
          return false;
        }

        const events = await clickhouseEvent.findByUserId(BigInt(project.projectId), user.id);
        return events.length >= 2;
      });

      const identifiedUser = await clickhouseUser.findByIdentifier(BigInt(project.projectId), 'query-user');
      const { startDate, endDate } = getQueryRange();
      const [users, latestEvents, filterableData] = await Promise.all([
        clickhouseEvent.queryUsers({
          projectId: BigInt(project.projectId),
          filterQueries: '',
          startDate,
          endDate,
        }),
        clickhouseEvent.getLatestEventsByUserId({
          projectId: BigInt(project.projectId),
          userId: identifiedUser!.id,
          limit: 10,
          startDate,
          endDate,
        }),
        clickhouseEvent.getFilterableData(BigInt(project.projectId), startDate, endDate),
      ]);

      expect(users).toHaveLength(1);
      expect(users[0].identifier).toBe('query-user');
      expect(latestEvents.map((event) => event.name)).toEqual(['SignupClicked', '$$pageView']);
      expect(filterableData.eventNames).toContain('SignupClicked');
      expect(filterableData.pages.pathnames).toContain('/pricing');
      await expectActiveUserMetrics(project.projectId, 1);
    } finally {
      await cleanupProject(project);
    }
  });

  it('calculates funnel stages across anonymous, identified, and merged users', async () => {
    const project = nextProjectContext();
    await createProject(project);

    const funnelSteps: FunnelStep[] = [
      {
        id: 'visited-pricing',
        name: 'Visited pricing',
        filter: {
          type: 'page',
          pathFilter: { operator: 'is', value: '/pricing' },
        },
      },
      {
        id: 'clicked-signup',
        name: 'Clicked signup',
        filter: {
          type: 'event',
          nameFilter: { operator: 'is', value: 'SignupClicked' },
        },
      },
      {
        id: 'visited-success',
        name: 'Visited success',
        filter: {
          type: 'page',
          pathFilter: { operator: 'is', value: '/success' },
        },
      },
    ];

    try {
      const funnel = await dbFunnel.create({
        projectId: project.projectId,
        name: 'Pricing to signup',
        icon: null,
        steps: funnelSteps,
      });

      await ingestPageView(project, {
        url: `https://${project.domain}/pricing`,
        userAgent: `${TEST_USER_AGENT} anonymous-step-1`,
        contextId: 'funnel-anonymous-step-1',
      });

      await identifyUser(project, 'identified-step-2');
      await ingestPageView(project, {
        url: `https://${project.domain}/pricing`,
        identifier: 'identified-step-2',
        contextId: 'funnel-identified-step-2-page',
      });
      await ingestEvent(project, {
        name: 'SignupClicked',
        url: `https://${project.domain}/pricing`,
        identifier: 'identified-step-2',
        contextId: 'funnel-identified-step-2-event',
      });

      await identifyUser(project, 'identified-complete');
      await ingestPageView(project, {
        url: `https://${project.domain}/pricing`,
        identifier: 'identified-complete',
        contextId: 'funnel-identified-complete-page',
      });
      await ingestEvent(project, {
        name: 'SignupClicked',
        url: `https://${project.domain}/pricing`,
        identifier: 'identified-complete',
        contextId: 'funnel-identified-complete-event',
      });
      await ingestPageView(project, {
        url: `https://${project.domain}/success`,
        identifier: 'identified-complete',
        contextId: 'funnel-identified-complete-success',
      });

      await identifyUser(project, 'merged-complete');
      const mergedAnonymousUserAgent = `${TEST_USER_AGENT} merged-anonymous-step-1`;
      await ingestPageView(project, {
        url: `https://${project.domain}/pricing`,
        userAgent: mergedAnonymousUserAgent,
        contextId: 'funnel-merged-anonymous-step-1',
      });
      await identifyUser(project, 'merged-complete', 'merged-complete', {
        'user-agent': mergedAnonymousUserAgent,
      });
      await waitForQueuesIdle(30000);
      await ingestEvent(project, {
        name: 'SignupClicked',
        url: `https://${project.domain}/pricing`,
        identifier: 'merged-complete',
        contextId: 'funnel-merged-complete-event',
      });
      await ingestPageView(project, {
        url: `https://${project.domain}/success`,
        identifier: 'merged-complete',
        contextId: 'funnel-merged-complete-success',
      });

      await identifyUser(project, 'event-only');
      await ingestEvent(project, {
        name: 'SignupClicked',
        url: `https://${project.domain}/pricing`,
        identifier: 'event-only',
        contextId: 'funnel-event-only',
      });

      await waitForQueuesIdle(30000);
      await optimizeEvents();

      await waitForStable(
        'funnel results to include all expected stages',
        async () => {
          const { startDate, endDate } = getQueryRange();
          const results = await clickhouseEvent.getFunnelResults(
            BigInt(project.projectId),
            funnel.steps as FunnelStep[],
            startDate,
            endDate,
          );

          return (
            JSON.stringify(results) ===
            JSON.stringify([
              { funnelStage: 1, userCount: 4 },
              { funnelStage: 2, userCount: 3 },
              { funnelStage: 3, userCount: 2 },
            ])
          );
        },
        30000,
      );

      const { startDate, endDate } = getQueryRange();
      const [funnelResults, mergedUser, completeUser, stepTwoUser] = await Promise.all([
        clickhouseEvent.getFunnelResults(BigInt(project.projectId), funnel.steps as FunnelStep[], startDate, endDate),
        clickhouseUser.findByIdentifier(BigInt(project.projectId), 'merged-complete'),
        clickhouseUser.findByIdentifier(BigInt(project.projectId), 'identified-complete'),
        clickhouseUser.findByIdentifier(BigInt(project.projectId), 'identified-step-2'),
      ]);

      expect(funnelResults).toEqual([
        { funnelStage: 1, userCount: 4 },
        { funnelStage: 2, userCount: 3 },
        { funnelStage: 3, userCount: 2 },
      ]);
      expect(mergedUser).not.toBeNull();
      expect(completeUser).not.toBeNull();
      expect(stepTwoUser).not.toBeNull();

      const [mergedProgress, completeProgress, stepTwoProgress] = await Promise.all([
        clickhouseEvent.getUserFunnelProgress(
          BigInt(project.projectId),
          mergedUser!.id,
          [{ id: funnel.id, name: funnel.name, steps: funnel.steps as FunnelStep[] }],
          startDate,
          endDate,
        ),
        clickhouseEvent.getUserFunnelProgress(
          BigInt(project.projectId),
          completeUser!.id,
          [{ id: funnel.id, name: funnel.name, steps: funnel.steps as FunnelStep[] }],
          startDate,
          endDate,
        ),
        clickhouseEvent.getUserFunnelProgress(
          BigInt(project.projectId),
          stepTwoUser!.id,
          [{ id: funnel.id, name: funnel.name, steps: funnel.steps as FunnelStep[] }],
          startDate,
          endDate,
        ),
      ]);

      expect(mergedProgress).toEqual([
        {
          funnelId: funnel.id,
          funnelName: funnel.name,
          completedStep: 3,
          totalSteps: 3,
        },
      ]);
      expect(completeProgress).toEqual([
        {
          funnelId: funnel.id,
          funnelName: funnel.name,
          completedStep: 3,
          totalSteps: 3,
        },
      ]);
      expect(stepTwoProgress).toEqual([
        {
          funnelId: funnel.id,
          funnelName: funnel.name,
          completedStep: 2,
          totalSteps: 3,
        },
      ]);
      await expectActiveUserMetrics(project.projectId, 5);
    } finally {
      await cleanupProject(project);
    }
  });
});
