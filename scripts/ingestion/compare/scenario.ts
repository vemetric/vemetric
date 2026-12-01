/**
 * Ingestion comparison scenario, run by `compare-refs.ts` inside the hub of each checked-out code
 * version (it is copied to apps/hub/tests and removed afterwards). It drives the in-process hub
 * and workers with a fixed traffic script on a controlled clock and writes a normalized snapshot
 * of the resulting analytics state to INGESTION_COMPARE_OUT. Random ids (sessions, events,
 * devices) are replaced by stable labels, so snapshots of different versions can be diffed.
 * It only uses APIs that exist in every compared version. It clears its databases and Redis, so it
 * refuses to run outside the disposable `vm_compare_*` databases that `compare-refs.ts` creates.
 */
import { writeFileSync } from 'node:fs';
import { EventNames } from '@vemetric/common/event';
import type { Queue, Worker } from 'bullmq';
import { clickhouseClient, clickhouseDevice, clickhouseEvent, clickhouseSession, clickhouseUser } from 'clickhouse';
import { prismaClient } from 'database';
import Redis from 'ioredis';
import { afterAll, describe, expect, it, vi } from 'vitest';

vi.mock('@vemetric/common/request-ip', () => ({ getClientIp: () => '127.0.0.1' }));

const BASE = Date.UTC(2026, 8, 20, 10, 0, 0);
const PROJECT = {
  projectId: '9920000000000001',
  organizationId: 'diff-org',
  token: 'diff-token',
  domain: 'diff.example.com',
};
const UA = {
  desktop:
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36',
  iphone:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
  firefox: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:130.0) Gecko/20100101 Firefox/130.0',
  android:
    'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Mobile Safari/537.36',
  server: 'node-fetch/1.0',
  ipad: 'Mozilla/5.0 (iPad; CPU OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
  edge: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36 Edg/128.0.0.0',
  linux: 'Mozilla/5.0 (X11; Linux x86_64; rv:130.0) Gecko/20100101 Firefox/130.0',
};
const ANDROID_HINTS = { 'sec-ch-ua-platform': '"Android"', 'sec-ch-ua-mobile': '?1', 'sec-ch-ua-model': '"Pixel 8"' };
const burstUa = (i: number) =>
  `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/12${i}.0.0.0 Safari/537.36`;

let hubFetch: (request: Request) => Promise<Response>;
const workers: Worker[] = [];
let queues: Queue[] = [];
let redis: Redis;
let ingestion: {
  flushSessionBuffer: () => Promise<number>;
  // Versions that buffer user writes in Redis
  flushUserBuffer?: () => Promise<number>;
  closeStateRedis: () => Promise<void>;
} | null = null;

const at = (seconds: number) => vi.setSystemTime(BASE + seconds * 1000);

async function send(path: '/e' | '/i' | '/l', userAgent: string, body: Record<string, unknown>, extra = {}) {
  const response = await hubFetch(
    new Request(`http://hub.test${path}`, {
      method: 'POST',
      headers: new Headers({
        'content-type': 'application/json',
        token: PROJECT.token,
        'allow-cookies': 'false',
        'user-agent': userAgent,
        'v-sdk': 'integration-test',
        ...extra,
      }),
      body: JSON.stringify(body),
    }),
  );
  expect(response.status, `${path} ${JSON.stringify(body)}`).toBe(200);
}
const pageView = (ua: string, url: string, extra: Record<string, unknown> = {}, headers = {}) =>
  send('/e', ua, { name: EventNames.PageView, url, ...extra }, headers);

// Waits until all queues (except the given ones) are empty and buffered state is written.
async function idle({ except = [] as string[] } = {}) {
  const started = Date.now();
  while (Date.now() - started < 60_000) {
    const counts = await Promise.all(
      queues
        .filter((queue) => !except.includes(queue.name))
        .map((queue) => queue.getJobCounts('waiting', 'active', 'delayed', 'prioritized', 'paused')),
    );
    if (counts.every((count) => Object.values(count).every((value) => value === 0))) {
      if (!ingestion) return;
      await ingestion.flushSessionBuffer();
      await ingestion.flushUserBuffer?.();
      const dirty = await Promise.all([redis.zcard('vm:{session-state}:dirty'), redis.zcard('vm:{user-state}:dirty')]);
      if (dirty.every((count) => count === 0)) return;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('queues did not become idle');
}

async function expireHubSessions() {
  const keys = await redis.keys('sessionid:*');
  if (keys.length) await redis.del(...keys);
}

// Seconds since the scenario start. Every scripted step starts on a whole second; the clock keeps
// running in real time, so sub-second parts are processing jitter and are rounded away.
const offset = (value: string) =>
  Math.round((Date.parse(value.replace(' ', 'T') + (value.endsWith('Z') ? '' : 'Z')) - BASE) / 1000);

describe('ingestion comparison scenario', () => {
  afterAll(async () => {
    await Promise.all(workers.map((worker) => worker.close()));
    await redis?.quit();
    await ingestion?.closeStateRedis();
    await prismaClient.$disconnect();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('produces a snapshot', async () => {
    const postgresDb = process.env.DATABASE_URL && new URL(process.env.DATABASE_URL).pathname.slice(1);
    if (
      !process.env.CLICKHOUSE_DB?.startsWith('vm_compare_') ||
      !postgresDb?.startsWith('vm_compare_') ||
      !process.env.INGESTION_COMPARE_OUT
    ) {
      throw new Error('Run the scenario through compare-refs.ts, which provides disposable vm_compare_* databases');
    }
    const redisUrl = process.env.REDIS_URL!;
    vi.stubGlobal('Bun', {
      readableStreamToText: async (stream: ReadableStream) => await new Response(stream).text(),
    });
    redis = new Redis(redisUrl);
    await redis.flushdb();

    for (const table of ['event', 'event_v2', 'user', 'session_v3', 'device_v2']) {
      await clickhouseClient.command({ query: `TRUNCATE TABLE IF EXISTS ${table}` });
    }
    await prismaClient.userIdentificationMap.deleteMany({ where: { projectId: PROJECT.projectId } });
    await prismaClient.project.deleteMany({ where: { id: PROJECT.projectId } });
    await prismaClient.organization.deleteMany({ where: { id: PROJECT.organizationId } });
    await prismaClient.organization.create({ data: { id: PROJECT.organizationId, name: 'Diff' } });
    await prismaClient.project.create({
      data: {
        id: PROJECT.projectId,
        organizationId: PROJECT.organizationId,
        name: 'Diff',
        domain: PROJECT.domain,
        token: PROJECT.token,
      },
    });

    vi.useFakeTimers({ toFake: ['Date'], shouldAdvanceTime: true });
    at(-60);

    ingestion = await import('../../worker/src/ingestion').catch(() => null);
    const { app } = await import('../src/app');
    hubFetch = async (request) => await app.fetch(request);
    const w = {
      event: (await import('../../worker/src/workers/event-worker')).initEventWorker,
      session: (await import('../../worker/src/workers/session-worker')).initSessionWorker,
      device: (await import('../../worker/src/workers/device-worker')).initDeviceWorker,
      createUser: (await import('../../worker/src/workers/create-user-worker')).initCreateUserWorker,
      updateUser: (await import('../../worker/src/workers/update-user-worker')).initUpdateUserWorker,
      enrichUser: (await import('../../worker/src/workers/enrich-user-worker')).initEnrichUserWorker,
      mergeUser: (await import('../../worker/src/workers/merge-user-worker')).initMergeUserWorker,
    };
    const replicas = Number(process.env.INGESTION_COMPARE_REPLICAS ?? 1);
    for (let replica = 0; replica < replicas; replica++) {
      workers.push(...(await Promise.all(Object.values(w).map((init) => init()))));
    }
    queues = [
      (await import('@vemetric/queues/event-queue')).eventQueue,
      (await import('@vemetric/queues/session-queue')).sessionQueue,
      (await import('@vemetric/queues/create-device-queue')).createDeviceQueue,
      (await import('@vemetric/queues/create-user-queue')).createUserQueue,
      (await import('@vemetric/queues/update-user-queue')).updateUserQueue,
      (await import('@vemetric/queues/enrich-user-queue')).enrichUserQueue,
      (await import('@vemetric/queues/merge-user-queue')).mergeUserQueue,
    ];

    // Phase 1: anonymous sessions from several devices, referrers, UTM tags, custom and server events.
    at(0);
    await pageView(
      UA.desktop,
      'https://diff.example.com/landing?utm_source=news&utm_medium=email&utm_campaign=fall',
      {},
      {
        'v-referrer': 'https://news.ycombinator.com/item?id=1',
      },
    );
    at(5);
    await pageView(UA.iphone, 'https://diff.example.com/', {}, { 'v-referrer': 'https://www.google.com/' });
    at(10);
    await pageView(UA.android, 'https://diff.example.com/docs', {}, ANDROID_HINTS);
    at(15);
    await send('/e', UA.server, { name: 'webhook_received', customData: { source: 'stripe' } });
    at(20);
    await pageView(UA.desktop, 'https://diff.example.com/pricing');
    at(30);
    await pageView(UA.firefox, 'https://diff.example.com/pricing?ref=producthunt');
    at(40);
    await send('/e', UA.desktop, {
      name: 'signup_click',
      url: 'https://diff.example.com/pricing',
      customData: { plan: 'pro' },
    });
    at(45);
    await pageView(UA.android, 'https://diff.example.com/docs/setup', {}, ANDROID_HINTS);
    at(65);
    await pageView(UA.iphone, 'https://diff.example.com/blog/post-1');
    at(70);
    await send('/l', UA.desktop, {});
    at(90);
    await send('/l', UA.android, {}, ANDROID_HINTS);
    await idle();

    // Phase 2: identification of a new user, then a merge of another device into that user.
    at(120);
    await send('/i', UA.iphone, { identifier: 'alice', displayName: 'Alice' });
    await idle();
    at(130);
    await pageView(UA.iphone, 'https://diff.example.com/account', { identifier: 'alice' });
    await idle();
    at(200);
    await send('/i', UA.firefox, { identifier: 'alice', displayName: 'Alice A.' });
    at(210);
    await pageView(UA.firefox, 'https://diff.example.com/account/settings', { identifier: 'alice' });
    await idle();

    // Phase 3: new sessions after inactivity, server-side event for an identified user.
    await expireHubSessions();
    at(3600);
    await pageView(UA.desktop, 'https://diff.example.com/landing', {}, { 'v-referrer': 'https://twitter.com/someone' });
    at(3610);
    await send('/e', UA.server, { name: 'invoice_paid', identifier: 'alice', customData: { amount: 10 } });
    at(3650);
    await pageView(UA.desktop, 'https://diff.example.com/features?utm_source=twitter');
    at(3700);
    await send('/l', UA.desktop, {});
    await idle();

    // Phase 4: a burst of concurrent visitors, each with several pageviews.
    for (let round = 0; round < 4; round++) {
      at(7200 + round * 15);
      await Promise.all(
        Array.from({ length: 10 }, (_, i) =>
          pageView(
            burstUa(i),
            `https://diff.example.com/burst/${i}/${round}`,
            {},
            round === 0 && i % 2 === 0 ? { 'v-referrer': 'https://www.bing.com/' } : {},
          ),
        ),
      );
    }
    at(7300);
    await Promise.all(Array.from({ length: 10 }, (_, i) => send('/l', burstUa(i), {})));
    await idle();

    // Phase 5: logins of an existing user. First on a tablet while the user is active on the phone,
    // with tablet activity before and during the phone session.
    // The clock jumps more than a minute between these steps, longer than a later event of a new
    // session waits for the creating one, so each visit's first event is processed first.
    await expireHubSessions();
    at(8000);
    await pageView(UA.ipad, 'https://diff.example.com/landing', {}, { 'v-referrer': 'https://www.google.com/' });
    await idle();
    at(8300);
    await pageView(UA.ipad, 'https://diff.example.com/pricing');
    at(8600);
    await pageView(UA.iphone, 'https://diff.example.com/dashboard', { identifier: 'alice' });
    await idle();
    at(8900);
    await pageView(UA.ipad, 'https://diff.example.com/docs');
    at(9200);
    await pageView(UA.iphone, 'https://diff.example.com/reports', { identifier: 'alice' });
    await idle();
    at(9300);
    await send('/i', UA.ipad, { identifier: 'alice', displayName: 'Alice' });
    at(9310);
    await pageView(UA.ipad, 'https://diff.example.com/account', { identifier: 'alice' });
    await idle();

    // Then, more than 30 minutes later, on another computer without an active session of the user.
    await expireHubSessions();
    at(11200);
    await pageView(UA.edge, 'https://diff.example.com/landing', {}, { 'v-referrer': 'https://duckduckgo.com/' });
    await idle();
    at(11260);
    await pageView(UA.edge, 'https://diff.example.com/pricing');
    await idle();
    at(11320);
    await send('/i', UA.edge, { identifier: 'alice', displayName: 'Alice' });
    at(11325);
    await pageView(UA.edge, 'https://diff.example.com/account', { identifier: 'alice' });
    await idle();

    // Then, again later, with a pre-login event that is processed only after the merge ran.
    await expireHubSessions();
    const eventWorkers = workers.filter((worker) => worker.name === 'event');
    await Promise.all(eventWorkers.map((worker) => worker.pause()));
    at(13200);
    await pageView(UA.linux, 'https://diff.example.com/late');
    at(13210);
    await send('/i', UA.linux, { identifier: 'alice', displayName: 'Alice' });
    await idle({ except: ['event'] });
    eventWorkers.forEach((worker) => worker.resume());
    await idle();
    vi.useRealTimers();
    // Compare the settled state: reads without FINAL depend on when ClickHouse merges parts in
    // the background, which differs between runs, not between versions.
    const existing = (await (
      await clickhouseClient.query({
        query: `SELECT name FROM system.tables WHERE database = currentDatabase()
          AND name IN ('event', 'event_v2', 'session_v3', 'device_v2')`,
        format: 'JSONEachRow',
      })
    ).json()) as Array<{ name: string }>;
    const existingTables = new Set(existing.map((t) => t.name));
    for (const name of existingTables) {
      await clickhouseClient.command({ query: `OPTIMIZE TABLE ${name} FINAL` });
    }

    // Snapshot
    const projectId = BigInt(PROJECT.projectId);
    const events = (await (
      await clickhouseClient.query({
        query: existingTables.has('event_v2')
          ? `SELECT * FROM event_v2 FINAL WHERE projectId = ${projectId} ORDER BY createdAt, name`
          : `SELECT * FROM event FINAL WHERE projectId = ${projectId} AND sign = 1 ORDER BY createdAt, name`,
        format: 'JSONEachRow',
      })
    ).json()) as Array<Record<string, any>>;
    const userIds = Array.from(new Set(events.map((e) => String(e.userId))));
    const users = new Map<string, string>();
    for (const userId of userIds) {
      const user = await clickhouseUser.findById(projectId, BigInt(userId));
      const firstUa = events.find((e) => String(e.userId) === userId)!.userAgent;
      users.set(userId, user?.identifier ? `id:${user.identifier}` : `ua:${firstUa}`);
    }
    const userLabel = (id: unknown) => users.get(String(id)) ?? `unknown:${id}`;

    const sessionLabels = new Map<string, string>();
    const sessions: unknown[] = [];
    const devices: unknown[] = [];
    const userRows: unknown[] = [];
    for (const [userId, label] of users) {
      for (const s of await clickhouseSession.findByUserId(projectId, BigInt(userId))) {
        const sessionLabel = `${label}@${offset(s.startedAt)}`;
        sessionLabels.set(s.id, sessionLabel);
        const { id: _id, projectId: _p, userId: _u, startedAt, endedAt, deleted: _d, ...rest } = s as any;
        sessions.push({
          session: sessionLabel,
          user: label,
          startedAt: offset(startedAt),
          endedAt: offset(endedAt),
          ...rest,
        });
      }
      for (const d of await clickhouseDevice.findByUserId(projectId, BigInt(userId))) {
        const { id: _id, projectId: _p, userId: _u, createdAt: _c, deleted: _d, ...rest } = d as any;
        devices.push({ user: label, ...rest });
      }
      const user = await clickhouseUser.findById(projectId, BigInt(userId), true);
      if (user) {
        const { id: _id, projectId: _p, initialDeviceId: _i, createdAt, updatedAt, firstSeenAt, ...rest } = user as any;
        userRows.push({
          user: label,
          createdAt: offset(createdAt),
          updatedAt: offset(updatedAt),
          firstSeenAt: offset(firstSeenAt),
          ...rest,
        });
      }
    }
    const eventRows = events.map((e) => {
      const { id: _id, projectId: _p, userId, sessionId, deviceId: _d, createdAt, sign: _s, revision: _r, ...rest } = e;
      return {
        user: userLabel(userId),
        session: sessionLabels.get(sessionId) ?? `missing:${sessionId ? 'set' : ''}`,
        createdAt: offset(createdAt),
        ...rest,
      };
    });

    const range = { startDate: new Date(BASE - 3600_000), endDate: new Date(BASE + 4 * 3600_000) };
    const opts = { ...range, filterQueries: '', filterConfig: undefined, timeSpan: '24hrs' } as any;
    const dashboards = {
      visitDuration: await clickhouseSession.getVisitDurationTimeSeries(projectId, opts),
      countries: await clickhouseSession.getCountryCodes(projectId, opts),
      cities: await clickhouseSession.getCities(projectId, opts),
      sources: Object.fromEntries(
        await Promise.all(
          (['referrer', 'referrerType', 'referrerUrl', 'utmSource', 'utmMedium', 'utmCampaign'] as const).map(
            async (source) => [
              source,
              // Other columns of this query are any() picks and therefore arbitrary.
              (await clickhouseSession.getTopSources(projectId, source, opts))
                .map((row: any) => [row[source], row.users])
                .sort(),
            ],
          ),
        ),
      ),
      activeUsers: await clickhouseEvent.getActiveUsers(projectId, range),
      pages: (await clickhouseEvent.getMostVisitedPages(projectId, opts)).sort(
        (a: any, b: any) =>
          b.users - a.users ||
          b.pageViews - a.pageViews ||
          a.origin.localeCompare(b.origin) ||
          a.pathname.localeCompare(b.pathname),
      ),
      browsers: (await clickhouseEvent.getBrowsers(projectId, opts)).sort(
        (a: any, b: any) => b.users - a.users || a.browserName.localeCompare(b.browserName),
      ),
      devices: (await clickhouseEvent.getDevices(projectId, opts)).sort(
        (a: any, b: any) => b.users - a.users || a.deviceType.localeCompare(b.deviceType),
      ),
      os: (await clickhouseEvent.getOperatingSystems(projectId, opts)).sort(
        (a: any, b: any) => b.users - a.users || a.osName.localeCompare(b.osName),
      ),
      bounce: await clickhouseEvent.getBounceRateTimeSeries(projectId, opts),
      pageViews: await clickhouseEvent.getPageViewTimeSeries(projectId, opts),
      filterable: await clickhouseEvent.getFilterableData(projectId, range.startDate, range.endDate),
    };

    const sortKey = (value: unknown) => JSON.stringify(value);
    const sortRows = (rows: unknown[]) => [...rows].sort((a, b) => (sortKey(a) < sortKey(b) ? -1 : 1));
    const snapshot = {
      sessions: sortRows(sessions),
      devices: sortRows(devices),
      users: sortRows(userRows),
      events: sortRows(eventRows),
      dashboards,
    };
    // null and missing are treated alike; arrays of plain values come from unordered aggregations.
    const normalize = (_key: string, value: unknown) => {
      if (typeof value === 'bigint') return String(value);
      if (Array.isArray(value) && value.every((item) => item === null || typeof item !== 'object')) {
        return [...value].sort();
      }
      if (value && typeof value === 'object' && !Array.isArray(value)) {
        return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== null && item !== undefined));
      }
      return value;
    };
    writeFileSync(process.env.INGESTION_COMPARE_OUT!, JSON.stringify(snapshot, normalize, 2));
  }, 180_000);
});
