import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { clickhouseClient, clickhouseInsert } from '../src/client';
import { backfillEvents } from '../src/event-backfill';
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

describe.skipIf(process.env.INGESTION_STATE_TESTS !== '1')('event_v2 reads, writes and backfill against ClickHouse', () => {
  beforeAll(() => {
    if (!process.env.CLICKHOUSE_DB?.startsWith('vm_concurrency_test_')) {
      throw new Error('Use an isolated vm_concurrency_test_* database');
    }
  });
  beforeEach(async () => {
    for (const table of ['event', 'event_v2', 'session_v3', 'device_v2', 'user']) {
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
    expect(await clickhouseEvent.getUsagePerProject([String(projectId)], new Date(Date.UTC(2026, 8, 4)), new Date(Date.UTC(2026, 8, 5)))).toEqual([
      { projectId: String(projectId), events: 2 },
    ]);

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
      await clickhouseEvent.getUserFunnelProgress(projectId, alice, [{ id: 'f1', name: 'Signup', steps }], startDate, endDate),
    ).toEqual([{ funnelId: 'f1', funnelName: 'Signup', completedStep: 2, totalSteps: 2 }]);
    expect(
      await clickhouseEvent.getUserFunnelProgress(projectId, anon, [{ id: 'f1', name: 'Signup', steps }], startDate, endDate),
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

  it('backfills legacy event partitions into event_v2 idempotently, collapsing sign pairs and handling updates', async () => {
    const aug = (s: number) => at(s, 2026, 7); // 202608
    const sep = (s: number) => at(s, 2026, 8); // 202609

    const baseRow = (overrides: Record<string, unknown>) => ({
      ...EXAMPLE_EVENT,
      projectId,
      userId: anon,
      sessionId: 'S1',
      deviceId: BigInt(1),
      name: '$$pageView',
      isPageView: true,
      countryCode: 'AT',
      city: 'Vienna',
      latitude: null,
      longitude: null,
      origin: 'https://example.com',
      pathname: '/legacy',
      userIdentifier: '',
      userDisplayName: '',
      sign: 1,
      ...overrides,
    });

    await clickhouseInsert({
      table: 'event',
      values: [
        // Partition 202608: one cancelled + moved event, one untouched event with NULL lat/lng.
        baseRow({ id: 'aug-moved', createdAt: aug(10), userId: anon, sign: 1 }),
        baseRow({ id: 'aug-moved', createdAt: aug(10), userId: anon, sign: -1 }),
        baseRow({ id: 'aug-moved', createdAt: aug(10), userId: alice, userIdentifier: 'alice', sign: 1 }),
        baseRow({ id: 'aug-keep', createdAt: aug(20), userId: anon, latitude: null, longitude: null, sign: 1 }),
        // Partition 202609: a historical retry-before-merge bug left two live owners for the same id;
        // backfill must deterministically pick the identified owner.
        baseRow({ id: 'sep-dup', createdAt: sep(10), userId: anon, userIdentifier: '', sign: 1 }),
        baseRow({ id: 'sep-dup', createdAt: sep(10), userId: alice, userIdentifier: 'alice', sign: 1 }),
      ],
    });

    // Requires --writers-stopped unless --before-current-month or --verify-only.
    await expect(backfillEvents(clickhouseClient, { writersStopped: false })).rejects.toThrow('--writers-stopped');

    // Online pre-backfill of 202608 only.
    const pre = await backfillEvents(clickhouseClient, {
      writersStopped: false,
      beforeCurrentMonth: true,
      partitions: ['202608'],
    });
    expect(pre).toEqual({ partitionsProcessed: ['202608'], partitionsSkipped: [] });

    // Simulate a merge occurring in legacy `event` on 202608 AFTER online pre-backfill ran!
    await clickhouseInsert({
      table: 'event',
      values: [
        baseRow({ id: 'aug-keep', createdAt: aug(20), userId: anon, sign: -1 }),
        baseRow({ id: 'aug-keep', createdAt: aug(20), userId: alice, userIdentifier: 'alice', sign: 1 }),
      ],
    });

    // Final cutover pass with writersStopped: picks up the updated 202608 row (revision 2) AND copies 202609.
    const cutover = await backfillEvents(clickhouseClient, { writersStopped: true });
    expect(cutover).toEqual({ partitionsProcessed: ['202608', '202609'], partitionsSkipped: [] });

    // Idempotent re-run skips every partition immediately.
    const rerun = await backfillEvents(clickhouseClient, { writersStopped: true });
    expect(rerun).toEqual({ partitionsProcessed: [], partitionsSkipped: ['202608', '202609'] });

    // Verify final state in event_v2: all 3 events belong to alice, anon has 0, NULL lat/lng preserved.
    expect(await clickhouseEvent.findByUserId(projectId, anon)).toEqual([]);
    const aliceEvents = (await clickhouseEvent.findByUserId(projectId, alice)).sort((a, b) =>
      a.id.localeCompare(b.id),
    );
    expect(aliceEvents.map((e) => [e.id, e.userIdentifier, e.latitude])).toEqual([
      ['aug-keep', 'alice', null],
      ['aug-moved', 'alice', null],
      ['sep-dup', 'alice', null],
    ]);
  });
});
