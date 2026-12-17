import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { clickhouseClient } from '../src/client';
import { clickhouseDeletion } from '../src/models/deletion';
import { clickhouseEvent, EXAMPLE_EVENT, type ClickhouseEvent } from '../src/models/event';
import { clickhouseGlobe } from '../src/models/globe';
import { getUserFilterQueries } from '../src/utils/filters';

const projectId = BigInt('18446744073709551000');
const alice = BigInt('18446744073709551001');
const anon = BigInt('18446744073709551002');
const at = (seconds: number, year = 2026, monthIndex = 8) =>
  new Date(Date.UTC(year, monthIndex, 4, 12, 0, seconds)).toISOString().replace('T', ' ').replace('Z', '');

const makeEvent = (overrides: Partial<ClickhouseEvent> & { id: string }): ClickhouseEvent => ({
  ...EXAMPLE_EVENT,
  projectId,
  userId: alice,
  sessionId: 'sess-1',
  deviceId: BigInt(100),
  createdAt: at(0),
  name: '$$pageView',
  isPageView: true,
  countryCode: 'AT',
  city: 'Vienna',
  latitude: 48.2082,
  longitude: 16.3738,
  origin: 'https://example.com',
  pathname: '/home',
  referrer: 'Google',
  referrerUrl: 'https://www.google.com/',
  referrerType: 'search',
  clientName: 'Chrome',
  osName: 'macOS',
  deviceType: 'desktop',
  clientType: 'browser',
  userIdentifier: 'alice',
  userDisplayName: 'Alice',
  ...overrides,
});

describe.skipIf(process.env.INGESTION_STATE_TESTS !== '1')('event_v2 reads, writes and deletes', () => {
  beforeAll(() => {
    if (!process.env.CLICKHOUSE_DB?.startsWith('vm_concurrency_test_')) {
      throw new Error('Use an isolated vm_concurrency_test_* database');
    }
  });
  beforeEach(async () => {
    for (const table of ['event_v2', 'session_v3', 'device_v2', 'user']) {
      await clickhouseClient.command({ query: `TRUNCATE TABLE ${table}` });
    }
  });
  afterAll(async () => {
    await clickhouseClient.close();
  });

  it('preserves column defaults including referrerUrl, referrerType, requestHeaders, customData and revision', async () => {
    await clickhouseClient.insert({
      table: 'event_v2',
      format: 'JSONEachRow',
      values: [
        {
          projectId: String(projectId),
          userId: String(alice),
          sessionId: 's1',
          id: 'defaults',
          name: 'signup',
          createdAt: at(0),
          countryCode: 'AT',
          city: 'Vienna',
          osName: 'macOS',
          osVersion: '15',
          clientName: 'Chrome',
          clientVersion: '130',
          clientType: 'browser',
          deviceType: 'desktop',
          referrer: 'example.com',
        },
      ],
    });
    const result = await clickhouseClient.query({
      query:
        "SELECT referrerUrl, referrerType, requestHeaders, customData, importSource, isPageView, revision FROM event_v2 WHERE id = 'defaults'",
      format: 'JSONEachRow',
    });
    expect(await result.json()).toEqual([
      {
        referrerUrl: 'example.com',
        referrerType: 'unknown',
        requestHeaders: '{}',
        customData: '{}',
        importSource: '',
        isPageView: 0,
        revision: '1',
      },
    ]);
  });

  it('preserves same-millisecond events for the same user without collapsing', async () => {
    const ts = at(5);
    await clickhouseEvent.insert([
      makeEvent({ id: 'same-ms-1', createdAt: ts, pathname: '/a' }),
      makeEvent({ id: 'same-ms-2', createdAt: ts, pathname: '/b' }),
      makeEvent({ id: 'same-ms-3', createdAt: ts, name: 'click', isPageView: false, pathname: '/b' }),
    ]);
    await clickhouseClient.command({ query: 'OPTIMIZE TABLE event_v2 FINAL' });

    const events = await clickhouseEvent.findByUserId(projectId, alice);
    expect(events.map((e) => e.id).sort()).toEqual(['same-ms-1', 'same-ms-2', 'same-ms-3']);
    expect(await clickhouseEvent.getAllEventsCount(projectId)).toBe(3);
  });

  it('deduplicates retried inserts immediately on deduped reads and after merge on raw aggregates', async () => {
    const pv = makeEvent({ id: 'retry-pv', createdAt: at(10), pathname: '/pricing' });
    const custom = makeEvent({ id: 'retry-ev', createdAt: at(20), name: 'signup', isPageView: false });
    await Promise.all([clickhouseEvent.insert([pv, custom]), clickhouseEvent.insert([pv, custom])]);
    await clickhouseEvent.insert([pv]);

    const startDate = new Date(Date.UTC(2026, 8, 4, 11, 0, 0));
    const endDate = new Date(Date.UTC(2026, 8, 4, 13, 0, 0));
    const opts = { startDate, endDate, timeSpan: '24hrs' as const, filterQueries: '', filterConfig: undefined as any };

    // Per-user reads, live event feed, and billing usage deduplicate immediately without OPTIMIZE.
    expect((await clickhouseEvent.findByUserId(projectId, alice)).map((e) => e.id).sort()).toEqual([
      'retry-ev',
      'retry-pv',
    ]);
    expect(
      (await clickhouseEvent.getLatestEventsByProjectId({ projectId, startDate, endDate })).map((e) => e.id),
    ).toEqual(['retry-ev']);
    expect(
      await clickhouseEvent.getUsagePerProject(
        [String(projectId)],
        new Date(Date.UTC(2026, 8, 4)),
        new Date(Date.UTC(2026, 8, 5)),
      ),
    ).toEqual([{ projectId: String(projectId), events: 2 }]);

    // Raw aggregate charts settle once ClickHouse merges the part.
    await clickhouseClient.command({ query: 'OPTIMIZE TABLE event_v2 FINAL' });
    expect(await clickhouseEvent.getAllEventsCount(projectId)).toBe(2);
    expect(await clickhouseEvent.getPageViewTimeSeries(projectId, opts)).toMatchObject([{ count: 1 }]);
    expect(await clickhouseEvent.getEventsTimeSeries(projectId, opts)).toMatchObject([{ count: 1 }]);
  });

  it('handles multi-hop moveEvents, unmerged parts across bloom filter, and late insert retries', async () => {
    const e1 = makeEvent({
      id: 'hop-1',
      userId: anon,
      sessionId: 'S1',
      createdAt: at(10),
      userIdentifier: '',
      userDisplayName: '',
    });
    const e2 = makeEvent({
      id: 'hop-2',
      userId: anon,
      sessionId: 'S1',
      createdAt: at(20),
      name: 'signup',
      isPageView: false,
      userIdentifier: '',
      userDisplayName: '',
    });
    await clickhouseEvent.insert([e1, e2]);

    // Hop 1: move from anon -> alice in S1.
    const storedAnon = await clickhouseEvent.findByUserId(projectId, anon);
    expect(storedAnon).toHaveLength(2);
    await clickhouseEvent.moveEvents(
      storedAnon.map((from) => ({
        from,
        to: { ...from, userId: alice, userIdentifier: 'alice', userDisplayName: 'Alice' },
      })),
    );

    // Even without OPTIMIZE, anon must see 0 events (verifying the 2-step lookup does not let
    // user_id_idx skip the newer part owned by alice).
    expect(await clickhouseEvent.findByUserId(projectId, anon)).toEqual([]);
    expect(await clickhouseEvent.getFirstPageViewByUserId(projectId, anon)).toBeNull();
    expect(await clickhouseEvent.getLatestEventsByUserId({ projectId, userId: anon })).toEqual([]);
    expect((await clickhouseEvent.findByUserId(projectId, alice)).map((e) => e.id).sort()).toEqual(['hop-1', 'hop-2']);

    // Hop 2: move alice's events from S1 -> S0.
    const inS1 = await clickhouseEvent.findByUserIdInSessions(projectId, alice, ['S1']);
    expect(inS1).toHaveLength(2);
    await clickhouseEvent.moveEvents(inS1.map((from) => ({ from, to: { ...from, sessionId: 'S0' } })));

    expect(await clickhouseEvent.findByUserIdInSessions(projectId, alice, ['S1'])).toEqual([]);
    expect((await clickhouseEvent.findByUserIdInSessions(projectId, alice, ['S0'])).map((e) => e.id).sort()).toEqual([
      'hop-1',
      'hop-2',
    ]);
    expect(await clickhouseEvent.getSessionSummariesByUserId(projectId, alice, ['S1', 'S0'])).toEqual([
      {
        sessionId: 'S0',
        pageviews: 1,
        events: 1,
        clientName: 'Chrome',
        osName: 'macOS',
        deviceType: 'desktop',
      },
    ]);
    expect(await clickhouseEvent.getLatestEventsByUserId({ projectId, userId: alice, sessionId: 'S1' })).toEqual([]);
    expect(
      (await clickhouseEvent.getLatestEventsByUserId({ projectId, userId: alice, sessionId: 'S0' })).map((e) => e.id),
    ).toEqual(['hop-2', 'hop-1']);

    // Late retry of initial insert at revision 1 must not resurrect anon or S1.
    await clickhouseEvent.insert([e1, e2]);
    expect(await clickhouseEvent.findByUserId(projectId, anon)).toEqual([]);
    expect((await clickhouseEvent.findByUserIdInSessions(projectId, alice, ['S0'])).map((e) => e.sessionId)).toEqual([
      'S0',
      'S0',
    ]);

    // User-level and funnel queries must immediately resolve to alice only, even before OPTIMIZE.
    const startDate = new Date(Date.UTC(2026, 8, 4, 11, 0, 0));
    const endDate = new Date(Date.UTC(2026, 8, 4, 13, 0, 0));
    const users = await clickhouseEvent.queryUsers({ projectId, filterQueries: '', startDate, endDate });
    expect(users.map((u) => [u.id, u.identifier])).toEqual([[alice, 'alice']]);
    const buckets = await clickhouseGlobe.queryGlobeBuckets({ projectId, startDate, endDate });
    expect(buckets).toHaveLength(1);
    expect(buckets[0]!.userCount).toBe(1);
    expect(buckets[0]!.users.map((u) => u.id)).toEqual([alice]);

    // User filter subqueries + queryUsers must match alice, not anon.
    const { filterQueries } = getUserFilterQueries({
      projectId,
      startDate,
      endDate,
      filterConfig: {
        operator: 'and',
        filters: [{ type: 'event', nameFilter: { operator: 'is', value: 'signup' } }],
      },
    });
    const filteredUsers = await clickhouseEvent.queryUsers({ projectId, filterQueries, startDate, endDate });
    expect(filteredUsers.map((u) => u.id)).toEqual([alice]);

    // Funnel queries (both project-wide and per-user) must see alice completing both steps and anon none.
    const steps = [
      { id: '1', filter: { type: 'page' as const, pathFilter: { operator: 'is' as const, value: '/home' } } },
      { id: '2', filter: { type: 'event' as const, nameFilter: { operator: 'is' as const, value: 'signup' } } },
    ];
    expect(await clickhouseEvent.getFunnelResults(projectId, steps, startDate, endDate)).toEqual([
      { funnelStage: 1, userCount: 1 },
      { funnelStage: 2, userCount: 1 },
    ]);
    expect(
      await clickhouseEvent.getUserFunnelProgress(
        projectId,
        alice,
        [{ id: 'f1', name: 'Signup', steps }],
        startDate,
        endDate,
      ),
    ).toEqual([{ funnelId: 'f1', funnelName: 'Signup', completedStep: 2, totalSteps: 2 }]);
    expect(
      await clickhouseEvent.getUserFunnelProgress(
        projectId,
        anon,
        [{ id: 'f1', name: 'Signup', steps }],
        startDate,
        endDate,
      ),
    ).toEqual([]);

    // Raw aggregate charts settle to 1 active user once ClickHouse merges the part.
    await clickhouseClient.command({ query: 'OPTIMIZE TABLE event_v2 FINAL' });
    expect(await clickhouseEvent.getActiveUsers(projectId, { startDate, endDate })).toBe(1);
  });

  it('supports lightweight DELETE via clickhouseDeletion on event_v2, including unmerged moved events', async () => {
    const anon2 = BigInt('18446744073709551003');
    const bob = BigInt('18446744073709551004');
    const movedToAlice = makeEvent({
      id: 'moved-to-alice',
      userId: anon,
      createdAt: at(10),
      userIdentifier: '',
      userDisplayName: '',
    });
    const directAlice = makeEvent({
      id: 'direct-alice',
      userId: alice,
      createdAt: at(15),
    });
    const movedAfterCutoff = makeEvent({
      id: 'moved-after-cutoff',
      userId: anon,
      createdAt: at(30),
      userIdentifier: '',
      userDisplayName: '',
    });
    const movedToBob = makeEvent({
      id: 'moved-to-bob',
      userId: anon2,
      createdAt: at(20),
      userIdentifier: '',
      userDisplayName: '',
    });
    const staysAnon2 = makeEvent({
      id: 'stays-anon2',
      userId: anon2,
      createdAt: at(22),
      userIdentifier: '',
      userDisplayName: '',
    });
    await clickhouseEvent.insert([movedToAlice, directAlice, movedAfterCutoff, movedToBob, staysAnon2]);

    // Move events WITHOUT running OPTIMIZE, so revision 1 (under anon/anon2) and revision 2
    // (under alice/bob) remain in separate unmerged parts.
    const storedAnon = await clickhouseEvent.findByUserId(projectId, anon);
    await clickhouseEvent.moveEvents(
      storedAnon.map((from) => ({
        from,
        to: { ...from, userId: alice, userIdentifier: 'alice', userDisplayName: 'Alice' },
      })),
    );
    const storedAnon2 = await clickhouseEvent.findByUserId(projectId, anon2);
    await clickhouseEvent.moveEvents(
      storedAnon2
        .filter((e) => e.id === 'moved-to-bob')
        .map((from) => ({
          from,
          to: { ...from, userId: bob, userIdentifier: 'bob', userDisplayName: 'Bob' },
        })),
    );

    // 1. Deleting alice (while anon is NOT deleted) with a `before` cutoff must delete both
    // `direct-alice` and ALL revisions of `moved-to-alice` so rev 1 under anon does NOT resurrect,
    // while keeping `moved-after-cutoff`.
    await clickhouseDeletion.deleteUsers([
      { projectId, userIds: [alice], before: new Date(Date.UTC(2026, 8, 4, 12, 0, 25)) },
    ]);
    expect(await clickhouseEvent.findByUserId(projectId, anon)).toEqual([]);
    expect((await clickhouseEvent.findByUserId(projectId, alice)).map((e) => e.id)).toEqual(['moved-after-cutoff']);

    // 2. Deleting alice completely removes ALL revisions of `moved-after-cutoff` too (including
    // unmerged rev 1 under anon).
    await clickhouseDeletion.deleteUsers([{ projectId, userIds: [alice] }]);
    expect(await clickhouseEvent.findByUserId(projectId, anon)).toEqual([]);
    expect(await clickhouseEvent.findByUserId(projectId, alice)).toEqual([]);

    // 3. Deleting anon2 removes `stays-anon2` without deleting `moved-to-bob` (which moved to bob).
    await clickhouseDeletion.deleteUsers([{ projectId, userIds: [anon2] }]);
    expect(await clickhouseEvent.findByUserId(projectId, anon2)).toEqual([]);
    expect((await clickhouseEvent.findByUserId(projectId, bob)).map((e) => e.id)).toEqual(['moved-to-bob']);

    // Only `moved-to-bob` (1 row, rev 2 under bob) should remain in the entire table.
    expect(await clickhouseEvent.getAllEventsCount(projectId)).toBe(1);
    const rawCount = await clickhouseClient.query({
      query: `SELECT count() AS count FROM event_v2 WHERE projectId = ${projectId}`,
      format: 'JSONEachRow',
    });
    expect(Number((await rawCount.json<{ count: string }>())[0]?.count ?? -1)).toBe(1);
  }, 30_000);

  it('evaluates funnels strictly within [startDate, endDate) with unlimited default and optional finite windows', async () => {
    const bob = BigInt('18446744073709551005');
    // Alice signs up in Jan and subscribes 60 days later in March (inside [Jan 1, Apr 1)).
    // Bob signs up in Jan and subscribes in April (outside [Jan 1, Apr 1)).
    await clickhouseEvent.insert([
      makeEvent({
        id: 'alice-signup',
        userId: alice,
        isPageView: false,
        name: 'Signup',
        createdAt: '2026-01-10 10:00:00.000',
      }),
      makeEvent({
        id: 'alice-sub',
        userId: alice,
        isPageView: false,
        name: 'SubscriptionCreated',
        createdAt: '2026-03-11 10:00:00.000',
      }),
      makeEvent({
        id: 'bob-signup',
        userId: bob,
        isPageView: false,
        name: 'Signup',
        createdAt: '2026-01-15 10:00:00.000',
      }),
      makeEvent({
        id: 'bob-sub',
        userId: bob,
        isPageView: false,
        name: 'SubscriptionCreated',
        createdAt: '2026-04-05 10:00:00.000',
      }),
    ]);

    const steps = [
      {
        id: 'step-1',
        name: 'Signup',
        filter: { type: 'event' as const, nameFilter: { operator: 'is' as const, value: 'Signup' } },
      },
      {
        id: 'step-2',
        name: 'SubscriptionCreated',
        filter: { type: 'event' as const, nameFilter: { operator: 'is' as const, value: 'SubscriptionCreated' } },
      },
    ];
    const startDate = new Date(Date.UTC(2026, 0, 1));
    const endDate = new Date(Date.UTC(2026, 3, 1));

    // Default (unlimited) captures Alice's 60-day conversion inside [Jan 1, Apr 1); Bob's April sub is outside endDate.
    expect(await clickhouseEvent.getFunnelResults(projectId, steps, startDate, endDate)).toEqual([
      { funnelStage: 1, userCount: 2 },
      { funnelStage: 2, userCount: 1 },
    ]);

    // Narrowing to 7 days drops Alice's 60-day conversion.
    expect(await clickhouseEvent.getFunnelResults(projectId, steps, startDate, endDate, '7days')).toEqual([
      { funnelStage: 1, userCount: 2 },
    ]);
  });

  it('filters funnels and metrics by firstVisit for both identified (all-time) and anonymous (earliest session) users', async () => {
    const bob = BigInt('18446744073709551005');
    const deletedUser = BigInt('18446744073709551006');
    const anonNonMatching = BigInt('18446744073709551007');

    await clickhouseClient.insert({
      table: 'user',
      format: 'JSONEachRow',
      values: [
        // Alice first visited /blog/analytics in 2025 (before the query window).
        {
          projectId: String(projectId),
          id: String(alice),
          identifier: 'alice',
          displayName: 'Alice',
          createdAt: '2025-06-01 10:00:00.000',
          updatedAt: '2025-06-01 10:00:00.000',
          firstSeenAt: '2025-06-01 10:00:00.000',
          origin: 'https://example.com',
          pathname: '/blog/analytics',
          referrer: 'Google',
          referrerUrl: 'https://www.google.com/',
          referrerType: 'search',
          utmSource: 'google',
          utmMedium: 'organic',
          utmCampaign: 'seo',
        },
        // Bob first visited /pricing from GitHub (even if he later has a /blog session, his user.firstVisit wins).
        {
          projectId: String(projectId),
          id: String(bob),
          identifier: 'bob',
          displayName: 'Bob',
          createdAt: '2025-07-01 10:00:00.000',
          updatedAt: '2025-07-01 10:00:00.000',
          firstSeenAt: '2025-07-01 10:00:00.000',
          origin: 'https://example.com',
          pathname: '/pricing',
          referrer: 'GitHub',
          referrerUrl: 'https://github.com/',
          referrerType: 'unknown',
        },
        // Deleted user matched /blog/post originally, then was soft-deleted in a newer revision.
        {
          projectId: String(projectId),
          id: String(deletedUser),
          identifier: 'charlie',
          displayName: 'Charlie',
          deleted: 0,
          createdAt: '2025-06-01 10:00:00.000',
          updatedAt: '2025-06-01 10:00:00.000',
          firstSeenAt: '2025-06-01 10:00:00.000',
          origin: 'https://example.com',
          pathname: '/blog/post',
          referrer: 'Google',
          referrerType: 'search',
        },
        {
          projectId: String(projectId),
          id: String(deletedUser),
          identifier: 'charlie',
          displayName: 'Charlie',
          deleted: 1,
          createdAt: '2025-06-01 10:00:00.000',
          updatedAt: '2026-01-05 10:00:00.000',
          firstSeenAt: '2025-06-01 10:00:00.000',
          origin: 'https://example.com',
          pathname: '/blog/post',
          referrer: 'Google',
          referrerType: 'search',
        },
      ],
    });

    await clickhouseClient.insert({
      table: 'session_v3',
      format: 'JSONEachRow',
      values: [
        // Cookie-tracked anonymous user: first session in range is /blog/intro (Google search), second is /pricing (direct).
        {
          projectId: String(projectId),
          userId: String(anon),
          id: 'anon-sess-1',
          startedAt: '2026-01-05 10:00:00.000',
          endedAt: '2026-01-05 10:05:00.000',
          duration: 300,
          userIdentifier: null,
          userDisplayName: null,
          countryCode: 'AT',
          city: 'Vienna',
          origin: 'https://example.com',
          pathname: '/blog/intro',
          referrer: 'Google',
          referrerUrl: 'https://www.google.com/',
          referrerType: 'search',
          revision: 1,
          deleted: 0,
        },
        {
          projectId: String(projectId),
          userId: String(anon),
          id: 'anon-sess-2',
          startedAt: '2026-01-13 10:00:00.000',
          endedAt: '2026-01-13 10:05:00.000',
          duration: 300,
          userIdentifier: null,
          userDisplayName: null,
          countryCode: 'AT',
          city: 'Vienna',
          origin: 'https://example.com',
          pathname: '/pricing',
          referrer: '',
          referrerUrl: '',
          referrerType: 'none',
          revision: 1,
          deleted: 0,
        },
        // Second anonymous user: earliest session is /pricing (none), later visits /blog/intro (search) — must NOT match!
        {
          projectId: String(projectId),
          userId: String(anonNonMatching),
          id: 'anon2-sess-1',
          startedAt: '2026-01-04 10:00:00.000',
          endedAt: '2026-01-04 10:05:00.000',
          duration: 300,
          userIdentifier: null,
          userDisplayName: null,
          countryCode: 'AT',
          city: 'Vienna',
          origin: 'https://example.com',
          pathname: '/pricing',
          referrer: '',
          referrerUrl: '',
          referrerType: 'none',
          revision: 1,
          deleted: 0,
        },
        {
          projectId: String(projectId),
          userId: String(anonNonMatching),
          id: 'anon2-sess-2',
          startedAt: '2026-01-14 10:00:00.000',
          endedAt: '2026-01-14 10:05:00.000',
          duration: 300,
          userIdentifier: null,
          userDisplayName: null,
          countryCode: 'AT',
          city: 'Vienna',
          origin: 'https://example.com',
          pathname: '/blog/intro',
          referrer: 'Google',
          referrerUrl: 'https://www.google.com/',
          referrerType: 'search',
          revision: 1,
          deleted: 0,
        },
      ],
    });

    await clickhouseEvent.insert([
      makeEvent({
        id: 'alice-signup',
        userId: alice,
        isPageView: false,
        name: 'Signup',
        createdAt: '2026-01-10 10:00:00.000',
      }),
      makeEvent({
        id: 'alice-paid',
        userId: alice,
        isPageView: false,
        name: 'Paid',
        createdAt: '2026-02-20 10:00:00.000',
      }),
      makeEvent({
        id: 'bob-signup',
        userId: bob,
        isPageView: false,
        name: 'Signup',
        createdAt: '2026-01-11 10:00:00.000',
      }),
      makeEvent({
        id: 'deleted-signup',
        userId: deletedUser,
        isPageView: false,
        name: 'Signup',
        createdAt: '2026-01-12 10:00:00.000',
      }),
      makeEvent({
        id: 'anon-signup',
        userId: anon,
        isPageView: false,
        name: 'Signup',
        createdAt: '2026-01-13 10:00:00.000',
        userIdentifier: '',
        userDisplayName: '',
      }),
      makeEvent({
        id: 'anon2-signup',
        userId: anonNonMatching,
        isPageView: false,
        name: 'Signup',
        createdAt: '2026-01-14 10:00:00.000',
        userIdentifier: '',
        userDisplayName: '',
      }),
    ]);

    const startDate = new Date(Date.UTC(2026, 0, 1));
    const endDate = new Date(Date.UTC(2026, 3, 1));
    const steps = [
      {
        id: 'step-1',
        name: 'Signup',
        filter: { type: 'event' as const, nameFilter: { operator: 'is' as const, value: 'Signup' } },
      },
      {
        id: 'step-2',
        name: 'Paid',
        filter: { type: 'event' as const, nameFilter: { operator: 'is' as const, value: 'Paid' } },
      },
    ];

    const { filterQueries } = getUserFilterQueries({
      projectId,
      startDate,
      endDate,
      filterConfig: {
        operator: 'and',
        filters: [
          {
            type: 'firstVisit',
            pathFilter: { operator: 'startsWith', value: '/blog' },
            referrerTypeFilter: { operator: 'oneOf', value: ['search'] },
          },
          {
            type: 'event',
            nameFilter: { operator: 'is', value: 'Signup' },
          },
        ],
      },
    });

    // Alice (identified, 2025 /blog/analytics) and anon (earliest session /blog/intro) match.
    // Bob (/pricing), Charlie (soft-deleted), and anonNonMatching (earliest session /pricing) do not.
    expect(
      await clickhouseEvent.getFunnelResults(projectId, steps, startDate, endDate, undefined, filterQueries),
    ).toEqual([
      { funnelStage: 1, userCount: 2 },
      { funnelStage: 2, userCount: 1 },
    ]);
    expect(await clickhouseEvent.getActiveUsers(projectId, { startDate, endDate, filterQueries })).toBe(2);
  });
});
