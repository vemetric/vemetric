import { normalizeCountryCode } from '@vemetric/common/countries';
import { formatClickhouseDate } from '@vemetric/common/date';
import type { IEventFilter, IFilterConfig, stringOperatorsSchema } from '@vemetric/common/filters';
import type { FunnelConversionWindow, FunnelStep } from '@vemetric/common/funnel';
import type { GeoData } from '@vemetric/common/geo';
import { jsonStringify } from '@vemetric/common/json';
import type { IUserSortConfig } from '@vemetric/common/sort';
import { escape } from 'sqlstring';
import type { z } from 'zod';
import { clickhouseClient, clickhouseInsert, ingestionInsertSettings } from '../client';
import { EVENT_FINAL_TABLE_NAME, EVENT_TABLE_NAME, GLOBE_H3_RESOLUTION } from '../consts';
import type { DeviceData } from './device';
import { EXAMPLE_DEVICE_DATA } from './device';
import type { FilterOptions, ReferrerData, UrlData } from './session';
import {
  clickhouseSession,
  EXAMPLE_URL_DATA,
  getEffectiveLastSeenExpression,
  getOnlineSessionsByUserQuery,
  sessionRows,
} from './session';
import { USER_FIRST_VISIT_FIELDS, type ClickhouseUserFirstVisit } from './user';
import { clickhouseDateToISO, formatDateExpression } from '../utils/date';
import { getEventFilterQueries } from '../utils/filters';
import { buildStringFilterQuery } from '../utils/filters/base-filters';
import { buildBrowserFilterQueries } from '../utils/filters/browser-filter';
import { buildDeviceFilterQueries } from '../utils/filters/device-filter';
import { buildEventFilterQueries } from '../utils/filters/event-filter';
import { buildOsFilterQueries } from '../utils/filters/os-filter';
import { buildPageFilterQueries } from '../utils/filters/page-filter';
import { buildUserFilterQueries } from '../utils/filters/user-filter';
import { buildFunnelStepConditions, buildWindowFunnelSubquery, resolveFunnelWindow } from '../utils/funnel';
import { getMetricsGroupExpression, getMetricsGroupJoin, type MetricsQueryGrouping } from '../utils/query-group';
import { buildUserSortQueries } from '../utils/sort/user-sort';
import { withSpan } from '../utils/with-span';

const FIRST_VISIT_USER_COLUMNS = USER_FIRST_VISIT_FIELDS.map(
  (field) => `argMax(${field}, updatedAt) as firstVisit_${field}`,
).join(', ');
const FIRST_VISIT_SELECT = [
  'usr.hasUserRow as hasUserRow',
  ...USER_FIRST_VISIT_FIELDS.map((field) => `usr.firstVisit_${field} as firstVisit_${field}`),
].join(', ');

function mapFirstVisitRow(row: Record<string, unknown>): ClickhouseUserFirstVisit {
  return Object.fromEntries(
    USER_FIRST_VISIT_FIELDS.map((field) => [field, String(row[`firstVisit_${field}`] ?? '')]),
  ) as ClickhouseUserFirstVisit;
}

const BOUNCE_RATE_CALCULATION_QUERY = 'round(countIf(pageViews = 1) / count() * 100, 2)';

export { EVENT_FINAL_TABLE_NAME, EVENT_TABLE_NAME };
// Raw event_v2 (no FINAL), mirroring sessionRows() in session.ts: used for high-frequency
// aggregate charts, breakdowns, and existence checks where avoiding FINAL cuts peak RAM 5-13x
// and latency 2-3x. Unmerged moved/retried rows are rare and collapse on background merges.
const TABLE_NAME = EVENT_TABLE_NAME;
// Deduplicated event_v2 (with FINAL): used where row/user identity or exact counts matter
// (user list, live event feed, billing usage, funnels, globe).
const FINAL_TABLE_NAME = EVENT_FINAL_TABLE_NAME;

export type ClickhouseEvent = DeviceData &
  GeoData &
  UrlData &
  ReferrerData & {
    projectId: bigint;
    userId: bigint;
    sessionId: string;
    deviceId: bigint;
    contextId: string;
    createdAt: string;

    id: string;
    name: string;

    isPageView: boolean;

    // TODO: remove at a later point because we store headers anyways?, also from user table
    userAgent?: string;

    userIdentifier?: string;
    userDisplayName?: string;

    requestHeaders: Record<string, string>;
    customData: Record<string, any>;

    importSource?: string;
  };

export type EventRevisionRow = ClickhouseEvent & {
  revision: bigint;
};

export const EXAMPLE_EVENT: Required<ClickhouseEvent> = {
  ...EXAMPLE_DEVICE_DATA,
  ...EXAMPLE_URL_DATA,
  projectId: BigInt(1),
  userId: BigInt(1),
  sessionId: '',
  deviceId: BigInt(1),
  contextId: '',
  createdAt: '',
  id: '',
  name: '',
  isPageView: true,
  countryCode: '',
  city: '',
  latitude: null,
  longitude: null,
  userAgent: '',
  referrer: '',
  referrerUrl: '',
  referrerType: '',
  userIdentifier: '',
  userDisplayName: '',
  requestHeaders: {},
  customData: {},
  importSource: '',
};

const EVENT_KEYS = Object.keys(EXAMPLE_EVENT) as Array<keyof ClickhouseEvent>;
const EVENT_KEY_SELECTOR = EVENT_KEYS.join(', ');
// Stored as JSON strings. Listed explicitly: nullable columns like latitude also have an object-typed example value.
const JSON_KEYS: Array<keyof ClickhouseEvent> = ['queryParams', 'requestHeaders', 'customData'];
const BIGINT_KEYS = EVENT_KEYS.filter((key) => typeof EXAMPLE_EVENT[key] === 'bigint');

const mapRowToEvent = (row: Record<string, any>): ClickhouseEvent => {
  const event: ClickhouseEvent = JSON.parse(jsonStringify(EXAMPLE_EVENT));
  EVENT_KEYS.forEach((key) => {
    const keyValue = row[key];
    if (JSON_KEYS.includes(key)) {
      (event as any)[key] = keyValue ? JSON.parse(keyValue) : undefined;
    } else if (BIGINT_KEYS.includes(key)) {
      (event as any)[key] = BigInt(keyValue);
    } else if (key === 'countryCode') {
      event.countryCode = normalizeCountryCode(keyValue);
    } else {
      (event as any)[key] = keyValue;
    }
  });

  return event;
};

const mapRowToEventRevision = (row: Record<string, any>): EventRevisionRow => ({
  ...mapRowToEvent(row),
  revision: BigInt(row.revision),
});

interface CurrentUserEventRowsOptions {
  columns?: string;
  startDate?: Date;
  endDate?: Date;
  cursor?: string;
  date?: string;
  /** Extra predicate on immutable columns (pushed into both candidate scan and PK lookup). */
  immutableFilter?: string;
  /** Extra predicate ONLY on the candidate scan (e.g. sessionId IN (...)) so moved-away revisions are still seen. */
  candidateFilter?: string;
  /** Extra predicate applied AFTER resolving the latest revision per (createdAt, id). */
  outerFilter?: string;
  includeRevision?: boolean;
}

/**
 * Resolves the latest revision of every event currently owned by `userId` (or any of `userIds`).
 *
 * Uses a two-step lookup:
 * 1. Candidate scan on `(projectId, userId)` via the `user_id_idx` bloom filter to collect every
 *    immutable `(createdAt, id)` key the user ever owned.
 * 2. Primary-key lookup on `(projectId, createdAt, id)` across all parts to pick the highest
 *    `revision`, then filters to events still owned by the user.
 *
 * Filtering directly with `FROM event_v2 FINAL WHERE userId = ...` would be unsafe with
 * `user_id_idx`: the skip index runs before `FINAL` and could skip a part holding a newer revision
 * already moved to another user, resurrecting the stale row.
 */
function currentUserEventRows(
  projectId: bigint,
  userTarget: bigint | ReadonlyArray<bigint>,
  options: CurrentUserEventRowsOptions = {},
): string {
  const {
    columns = EVENT_KEY_SELECTOR,
    startDate,
    endDate,
    cursor,
    date,
    immutableFilter = '',
    candidateFilter = '',
    outerFilter = '',
    includeRevision = false,
  } = options;

  const userPredicate = Array.isArray(userTarget)
    ? `userId IN (${userTarget.map((id) => escape(id)).join(',')})`
    : `userId = ${escape(userTarget)}`;

  const timeFilters = [
    startDate ? `AND createdAt >= '${formatClickhouseDate(startDate)}'` : '',
    endDate ? `AND createdAt < '${formatClickhouseDate(endDate)}'` : '',
    cursor ? `AND createdAt < ${escape(cursor)}` : '',
    date ? `AND toDate(createdAt) = ${escape(date)}` : '',
  ]
    .filter(Boolean)
    .join(' ');

  const selectColumns = includeRevision ? `${columns}, revision` : columns;

  return `(SELECT ${selectColumns}
    FROM (
      SELECT ${selectColumns}
      FROM ${TABLE_NAME}
      WHERE projectId = ${escape(projectId)}
        ${timeFilters}
        ${immutableFilter}
        AND (createdAt, id) IN (
          SELECT createdAt, id
          FROM ${TABLE_NAME}
          WHERE projectId = ${escape(projectId)}
            AND ${userPredicate}
            ${timeFilters}
            ${immutableFilter}
            ${candidateFilter}
        )
      ORDER BY revision DESC
      LIMIT 1 BY createdAt, id
    )
    WHERE ${userPredicate}
      ${outerFilter})`;
}

const EVENT_LIMIT = 50;
const USER_LIMIT = 50;

interface OffsetUserPaginationOptions {
  type: 'offset';
  offset: number;
  limit: number;
}

interface LastSeenCursorUserPaginationOptions {
  type: 'lastSeenCursor';
  cursor?: {
    lastSeenAt: Date;
    userId: bigint;
  };
  limit: number;
}

type QueryUsersInput = {
  projectId: bigint;
  filterQueries: string;
  filterConfig?: IFilterConfig;
  search?: string;
  startDate?: Date;
  endDate?: Date;
} & (
  | {
      pagination?: OffsetUserPaginationOptions;
      sortConfig?: IUserSortConfig;
    }
  | {
      pagination: LastSeenCursorUserPaginationOptions;
      sortConfig?: never;
    }
);

function getApiEventMetricExpression(metric: 'users' | 'pageviews' | 'events'): string {
  if (metric === 'users') {
    return 'count(distinct userId)';
  }
  if (metric === 'pageviews') {
    return 'countIf(isPageView = 1)';
  }
  return 'countIf(isPageView <> 1)';
}

export const clickhouseEvent = {
  getFilterableData: withSpan('getFilterableData', async (projectId: bigint, startDate: Date, endDate?: Date) => {
    const formattedStartDate = formatClickhouseDate(startDate);
    const endDateClause = endDate ? `AND createdAt < '${formatClickhouseDate(endDate)}'` : '';

    // Raw reads on event_v2 (no FINAL) are exact here: event_v2 has no tombstones and every column
    // below (name, pathname, origin, clientName, deviceType, osName, isPageView, createdAt) is
    // immutable across user-merge revisions, so extra revisions cannot change distinct values.
    const resultSet = await clickhouseClient.query({
      query: `
        SELECT 
          (
            SELECT groupArrayDistinct(name)
            FROM ${TABLE_NAME}
            WHERE projectId = ${escape(projectId)} 
              AND createdAt >= '${formattedStartDate}'
              ${endDateClause}
              AND name <> ''
              AND isPageView <> 1
          ) as eventNames,
          (
            SELECT 
              groupArrayDistinct(pathname) as pathnames,
              groupArrayDistinct(origin) as origins,
              groupArrayDistinct(clientName) as clientNames,
              groupArrayDistinct(deviceType) as deviceTypes,
              groupArrayDistinct(osName) as osNames
            FROM ${TABLE_NAME}
            WHERE projectId = ${escape(projectId)} 
              AND createdAt >= '${formattedStartDate}'
              ${endDateClause}
              AND isPageView = 1
          ) as pages,
          (
            SELECT 
              groupArrayDistinct(referrer) as referrers,
              groupArrayDistinct(referrerUrl) as referrerUrls,
              groupArrayDistinct(utmCampaign) as utmCampaigns,
              groupArrayDistinct(utmContent) as utmContents,
              groupArrayDistinct(utmMedium) as utmMediums,
              groupArrayDistinct(utmSource) as utmSources,
              groupArrayDistinct(utmTerm) as utmTerms,
              groupArrayDistinct(countryCode) as countryCodes,
              groupArrayDistinct(city) as cities,
              groupArrayDistinct(referrerType) as referrerTypes
            FROM ${sessionRows(projectId, { startDate, endDate })}
          ) as sources
      `,
      format: 'JSONEachRow',
    });

    const result = await resultSet.json<{
      eventNames: string[];
      pages?: {
        pathnames?: string[];
        origins?: string[];
        clientNames?: string[];
        deviceTypes?: string[];
        osNames?: string[];
      };
      sources?: {
        referrers?: string[];
        referrerUrls?: string[];
        utmCampaigns?: string[];
        utmContents?: string[];
        utmMediums?: string[];
        utmSources?: string[];
        utmTerms?: string[];
        countryCodes?: string[];
        cities?: string[];
        referrerTypes?: string[];
      };
    }>();

    const row = result[0];

    return {
      eventNames: row?.eventNames ?? [],
      pages: {
        pathnames: row?.pages?.pathnames ?? [],
        origins: row?.pages?.origins ?? [],
        clientNames: row?.pages?.clientNames ?? [],
        deviceTypes: row?.pages?.deviceTypes ?? [],
        osNames: row?.pages?.osNames ?? [],
      },
      sources: {
        referrers: row?.sources?.referrers ?? [],
        referrerUrls: row?.sources?.referrerUrls ?? [],
        utmCampaigns: row?.sources?.utmCampaigns ?? [],
        utmContents: row?.sources?.utmContents ?? [],
        utmMediums: row?.sources?.utmMediums ?? [],
        utmSources: row?.sources?.utmSources ?? [],
        utmTerms: row?.sources?.utmTerms ?? [],
        countryCodes: row?.sources?.countryCodes ?? [],
        cities: row?.sources?.cities ?? [],
        referrerTypes: row?.sources?.referrerTypes ?? [],
      },
    };
  }),
  getFirstPageViewByUserId: async (projectId: bigint, userId: bigint): Promise<ClickhouseEvent | null> => {
    const resultSet = await clickhouseClient.query({
      query: `SELECT ${EVENT_KEY_SELECTOR}
        FROM ${currentUserEventRows(projectId, userId, { immutableFilter: 'AND isPageView = 1' })}
        ORDER BY createdAt ASC
        LIMIT 1`,
      format: 'JSONEachRow',
    });
    const result = (await resultSet.json()) as Array<any>;
    if (result.length === 0) {
      return null;
    }

    return mapRowToEvent(result[0]);
  },
  getLatestPageViewByUserId: async (projectId: bigint, userId: bigint): Promise<ClickhouseEvent | null> => {
    const resultSet = await clickhouseClient.query({
      query: `SELECT ${EVENT_KEY_SELECTOR}
        FROM ${currentUserEventRows(projectId, userId, { immutableFilter: 'AND isPageView = 1' })}
        ORDER BY createdAt DESC
        LIMIT 1`,
      format: 'JSONEachRow',
    });
    const result = (await resultSet.json()) as Array<any>;
    if (result.length === 0) {
      return null;
    }

    return mapRowToEvent(result[0]);
  },
  getFirstEvent: async (projectId: bigint): Promise<Pick<ClickhouseEvent, 'createdAt'> | null> => {
    // createdAt is immutable and event_v2 has no tombstones; ORDER BY (projectId, createdAt, id)
    // lets this read a single granule without FINAL.
    const resultSet = await clickhouseClient.query({
      query: `SELECT createdAt FROM ${TABLE_NAME} WHERE projectId = ${escape(projectId)} ORDER BY createdAt ASC LIMIT 1`,
      format: 'JSONEachRow',
    });
    const result = (await resultSet.json()) as Array<{ createdAt: string }>;
    if (result.length === 0) {
      return null;
    }

    return {
      createdAt: result[0].createdAt,
    };
  },
  findByUserId: async (projectId: bigint, userId: bigint): Promise<Array<EventRevisionRow>> => {
    const resultSet = await clickhouseClient.query({
      query: `SELECT ${EVENT_KEY_SELECTOR}, revision
        FROM ${currentUserEventRows(projectId, userId, { includeRevision: true })}`,
      format: 'JSONEachRow',
    });
    const result = (await resultSet.json()) as Array<any>;
    return result.map((row) => mapRowToEventRevision(row));
  },
  // Events of a user currently in the given sessions. Candidate keys are filtered by sessionId,
  // then resolved across all revisions so events already moved to another session are excluded.
  findByUserIdInSessions: async (
    projectId: bigint,
    userId: bigint,
    sessionIds: string[],
  ): Promise<Array<EventRevisionRow>> => {
    if (!sessionIds.length) return [];
    const sessionFilter = `AND sessionId IN (${sessionIds.map((id) => escape(id)).join(',')})`;
    const resultSet = await clickhouseClient.query({
      query: `SELECT ${EVENT_KEY_SELECTOR}, revision
        FROM ${currentUserEventRows(projectId, userId, {
          candidateFilter: sessionFilter,
          outerFilter: sessionFilter,
          includeRevision: true,
        })}`,
      format: 'JSONEachRow',
    });
    const result = (await resultSet.json()) as Array<any>;
    return result.map((row) => mapRowToEventRevision(row));
  },
  getSessionSummariesByUserId: async (
    projectId: bigint,
    userId: bigint,
    sessionIds: string[],
  ): Promise<
    Array<{
      sessionId: string;
      pageviews: number;
      events: number;
      clientName: string;
      osName: string;
      deviceType: string;
    }>
  > => {
    if (sessionIds.length === 0) return [];
    const sessionFilter = `AND sessionId IN (${sessionIds.map((id) => escape(id)).join(',')})`;
    const resultSet = await clickhouseClient.query({
      query: `
        SELECT
          e.sessionId as sessionId,
          countIf(e.isPageView = 1) as pageviews,
          countIf(e.isPageView <> 1) as events,
          argMaxIf(e.clientName, e.createdAt, e.clientName <> '' AND lowerUTF8(e.clientName) <> 'unknown') as clientName,
          argMaxIf(e.osName, e.createdAt, e.osName <> '' AND lowerUTF8(e.osName) <> 'unknown') as osName,
          argMaxIf(e.deviceType, e.createdAt, e.deviceType <> '' AND lowerUTF8(e.deviceType) <> 'unknown') as deviceType
        FROM ${currentUserEventRows(projectId, userId, {
          columns: 'userId, sessionId, createdAt, isPageView, clientName, osName, deviceType',
          candidateFilter: sessionFilter,
          outerFilter: sessionFilter,
        })} AS e
        GROUP BY e.sessionId`,
      format: 'JSONEachRow',
    });
    const rows = (await resultSet.json()) as Array<{
      sessionId: string;
      pageviews: number | string;
      events: number | string;
      clientName: string;
      osName: string;
      deviceType: string;
    }>;
    return rows.map((row) => ({
      sessionId: row.sessionId,
      pageviews: Number(row.pageviews ?? 0),
      events: Number(row.events ?? 0),
      clientName: row.clientName ?? '',
      osName: row.osName ?? '',
      deviceType: row.deviceType ?? '',
    }));
  },
  getLatestEventsByUserId: async (props: {
    projectId: bigint;
    userId: bigint;
    sessionId?: string;
    limit?: number;
    offset?: number;
    cursor?: string;
    startDate?: Date;
    endDate?: Date;
    date?: string; // YYYY-MM-DD format
    filterConfig?: IFilterConfig;
  }): Promise<Array<ClickhouseEvent>> => {
    const {
      projectId,
      userId,
      sessionId,
      limit = EVENT_LIMIT,
      offset,
      cursor,
      startDate,
      endDate,
      date,
      filterConfig,
    } = props;

    // Build filter queries using the existing filter system
    const { filterQueries } = filterConfig
      ? getEventFilterQueries({
          filterConfig,
        })
      : { filterQueries: '' };

    const sessionFilter = sessionId ? `AND sessionId = ${escape(sessionId)}` : '';
    const outerFilter = [sessionFilter, filterQueries || ''].filter(Boolean).join(' ');

    const resultSet = await clickhouseClient.query({
      query: `
        SELECT ${EVENT_KEY_SELECTOR}
        FROM ${currentUserEventRows(projectId, userId, {
          startDate,
          endDate,
          cursor,
          date,
          candidateFilter: sessionFilter,
          outerFilter,
        })}
        ORDER BY createdAt DESC
        LIMIT ${escape(limit)}
        ${offset !== undefined ? `OFFSET ${escape(offset)}` : ''}`,
      format: 'JSONEachRow',
    });

    const result = (await resultSet.json()) as Array<any>;
    return result.map(mapRowToEvent);
  },
  queryUsers: withSpan('queryUsers', async (input: QueryUsersInput) => {
    const {
      projectId,
      pagination = { type: 'offset', offset: 0, limit: USER_LIMIT },
      filterQueries,
      filterConfig,
      startDate,
      search,
      endDate,
      sortConfig,
    } = input;
    const userFilterQueries = filterConfig?.operator === 'and' ? buildUserFilterQueries(filterConfig) : '';
    const { joinClause, orderByClause, sortSelect, isSortByEvent } = buildUserSortQueries(
      sortConfig,
      projectId,
      startDate,
      endDate,
    );
    // Case-insensitive "contains" on the name and the identifier (e.g. an email address); unlike ILIKE, % and _ in
    // the search text match themselves.
    const searchQuery = search
      ? `AND (positionCaseInsensitiveUTF8(u.displayName, ${escape(search)}) > 0 OR positionCaseInsensitiveUTF8(u.identifier, ${escape(search)}) > 0)`
      : '';
    const lastSeenExpr = getEffectiveLastSeenExpression('u.maxEventCreatedAt', endDate);
    const cursor = pagination.type === 'lastSeenCursor' ? pagination.cursor : undefined;
    const cursorQuery = cursor
      ? `AND (${lastSeenExpr} < '${formatClickhouseDate(cursor.lastSeenAt)}' OR (${lastSeenExpr} = '${formatClickhouseDate(cursor.lastSeenAt)}' AND u.userId > ${escape(cursor.userId)}))`
      : '';

    const resultSet = await clickhouseClient.query({
      query: `SELECT u.userId as userId, u.identifier as identifier, u.displayName as displayName, u.countryCode as countryCode, u.city as city, ${lastSeenExpr} as maxCreatedAt, coalesce(s.isOnline, 0) as isOnline, if(u.latitude IS NULL OR u.longitude IS NULL, NULL, geoToH3(toFloat64(coalesce(u.latitude, 0)), toFloat64(coalesce(u.longitude, 0)), ${GLOBE_H3_RESOLUTION})) as h3BucketId, usr.avatarUrl as avatarUrl, usr.customData as customData, ${FIRST_VISIT_SELECT}${sortSelect}
            FROM (
              SELECT e.userId as userId,
                argMax(e.userIdentifier, e.createdAt) as identifier,
                argMax(e.userDisplayName, e.createdAt) as displayName,
                argMax(e.countryCode, e.createdAt) as countryCode,
                argMax(e.city, e.createdAt) as city,
                argMaxIf(e.latitude, e.createdAt, e.latitude IS NOT NULL AND e.longitude IS NOT NULL) as latitude,
                argMaxIf(e.longitude, e.createdAt, e.latitude IS NOT NULL AND e.longitude IS NOT NULL) as longitude,
                max(e.createdAt) as maxEventCreatedAt
              FROM ${TABLE_NAME} AS e FINAL
              WHERE e.projectId = ${escape(projectId)}
                ${startDate ? `AND e.createdAt >= '${formatClickhouseDate(startDate)}'` : ''}
                ${endDate ? `AND e.createdAt < '${formatClickhouseDate(endDate)}'` : ''}
                ${filterQueries || ''}
                ${userFilterQueries ? `AND (${userFilterQueries})` : ''}
              GROUP BY e.userId
            ) u
            LEFT ANY JOIN (
              ${getOnlineSessionsByUserQuery(projectId)}
            ) s ON u.userId = s.userId
            LEFT JOIN (
              SELECT id, argMax(avatarUrl, updatedAt) as avatarUrl, argMax(customData, updatedAt) as customData,
                1 as hasUserRow, ${FIRST_VISIT_USER_COLUMNS}
              FROM user
              WHERE projectId=${escape(projectId)}
              GROUP BY id
              HAVING argMax(deleted, updatedAt) = 0
            ) usr ON u.userId = usr.id
            ${joinClause}
            WHERE 1=1
            ${searchQuery}
            ${cursorQuery}
            ${orderByClause}
            LIMIT ${escape(pagination.limit)}
            ${pagination.type === 'offset' ? `OFFSET ${escape(pagination.offset)}` : ''}`,
      format: 'JSONEachRow',
    });
    const result = (await resultSet.json()) as Array<any>;
    const users = result.map((row) => {
      const data =
        typeof row.customData === 'string' && row.customData.length > 0
          ? (JSON.parse(row.customData) as Record<string, unknown>)
          : {};

      return {
        id: BigInt(row.userId),
        // Only identified users have a row in the user table, which stores their first visit.
        firstVisit: Number(row.hasUserRow) === 1 ? mapFirstVisitRow(row) : null,
        identifier: row.identifier as string,
        displayName: row.displayName as string,
        countryCode: normalizeCountryCode(row.countryCode),
        city: row.city as string,
        lastSeenAt: row.maxCreatedAt as string,
        lastEventFiredAt: isSortByEvent ? ((row.lastEventFiredAt as string | null) ?? null) : null,
        isOnline: Boolean(row.isOnline),
        avatarUrl: row.avatarUrl as string,
        h3BucketId: row.h3BucketId !== null ? String(row.h3BucketId) : null,
        data,
      };
    });

    // Hydrate lastSeenAt with finished-session endedAt for the returned page (without a full-period session FINAL join).
    // Skip for lastSeenCursor pagination so the cursor timestamp always matches the SQL lastSeenExpr.
    if (pagination.type === 'offset' && users.length > 0) {
      const latestEndedAtByUserId = await clickhouseSession.findLatestEndedAtByUserIds(
        projectId,
        users.map((user) => user.id),
        { startDate, endDate },
      );
      for (const user of users) {
        const sessionEndedAt = latestEndedAtByUserId.get(user.id);
        if (
          sessionEndedAt &&
          new Date(clickhouseDateToISO(sessionEndedAt)).getTime() >
            new Date(clickhouseDateToISO(user.lastSeenAt)).getTime()
        ) {
          user.lastSeenAt = sessionEndedAt;
        }
      }
    }

    return users;
  }),
  getAllEventsCount: withSpan('getAllEventsCount', async (projectId: bigint) => {
    const resultSet = await clickhouseClient.query({
      query: `SELECT count() as count FROM ${TABLE_NAME} WHERE projectId = ${escape(projectId)}`,
      format: 'JSONEachRow',
    });
    const result = (await resultSet.json()) as Array<{ count: string | number }>;
    return result.length > 0 ? Number(result[0].count) : 0;
  }),
  getActiveProjectsCountSince: withSpan('getActiveProjectsCountSince', async (sinceDate: Date) => {
    // projectId and createdAt are immutable and event_v2 has no tombstones, so no FINAL needed.
    const resultSet = await clickhouseClient.query({
      query: `SELECT count(distinct projectId) as projects FROM ${TABLE_NAME} WHERE createdAt >= '${formatClickhouseDate(sinceDate)}'`,
      format: 'JSONEachRow',
    });
    const result = (await resultSet.json()) as Array<any>;
    return result.length > 0 ? Number(result[0]['projects']) : 0;
  }),
  getEventsCountAcrossAllProjects: withSpan('getEventsCountAcrossAllProjects', async () => {
    const resultSet = await clickhouseClient.query({
      query: `SELECT count() as count FROM ${TABLE_NAME} WHERE createdAt >= NOW() - INTERVAL 24 HOUR`,
      format: 'JSONEachRow',
    });
    const result = (await resultSet.json()) as Array<{ count: string | number }>;
    return result.length > 0 ? Number(result[0].count) : 0;
  }),
  getPageViewTimeSeries: withSpan('getPageViewTimeSeries', async (projectId: bigint, filterOptions: FilterOptions) => {
    const { timeSpan, startDate, endDate, filterQueries, filterConfig } = filterOptions;
    const pageFilterQueries = buildPageFilterQueries(filterConfig);

    const resultSet = await clickhouseClient.query({
      query: `SELECT count(), ${formatDateExpression(
        { timeSpan, startDate, endDate },
        'createdAt',
      )} as date from ${TABLE_NAME} WHERE projectId=${escape(
        projectId,
      )} AND isPageView = 1 AND createdAt >= '${formatClickhouseDate(startDate)}'
      ${endDate ? `AND createdAt < '${formatClickhouseDate(endDate)}'` : ''}
      ${pageFilterQueries ? `AND (${pageFilterQueries})` : ''}
      ${filterQueries || ''} GROUP BY date;`,
      format: 'JSONEachRow',
    });
    const result = (await resultSet.json()) as Array<any>;
    if (result.length === 0) {
      return null;
    }

    return result.map((row) => ({
      count: Number(row['count()']),
      date: row['date'],
    }));
  }),
  getActiveUserTimeSeries: withSpan(
    'getActiveUserTimeSeries',
    async (projectId: bigint, filterOptions: Omit<FilterOptions, 'filterConfig'>) => {
      const { timeSpan, startDate, endDate, filterQueries } = filterOptions;

      const resultSet = await clickhouseClient.query({
        query: `SELECT count(distinct userId) as users, ${formatDateExpression(
          { timeSpan, startDate, endDate },
          'createdAt',
        )} as date from ${TABLE_NAME} WHERE projectId=${escape(projectId)} AND createdAt >= '${formatClickhouseDate(
          startDate,
        )}' ${endDate ? `AND createdAt < '${formatClickhouseDate(endDate)}'` : ''} ${filterQueries} GROUP BY date;`,
        format: 'JSONEachRow',
      });
      const result = (await resultSet.json()) as Array<any>;
      if (result.length === 0) {
        return null;
      }

      return result.map((row) => ({
        count: Number(row['users']),
        date: row['date'],
      }));
    },
  ),
  getCurrentActiveUsers: withSpan('getCurrentActiveUsers', async (projectId: bigint, filterQueries?: string) => {
    const resultSet = await clickhouseClient.query({
      query: `SELECT count() as users
        FROM (
          ${getOnlineSessionsByUserQuery(projectId)}
        )
        WHERE 1=1
        ${filterQueries || ''};`,
      format: 'JSONEachRow',
    });
    const result = (await resultSet.json()) as Array<any>;
    return Number(result[0]['users']);
  }),
  getActiveUsers: withSpan(
    'getActiveUsers',
    async (projectId: bigint, options: { startDate: Date; endDate?: Date; filterQueries?: string }) => {
      const { startDate, endDate, filterQueries } = options;
      const resultSet = await clickhouseClient.query({
        query: `SELECT count(distinct userId) as users from ${TABLE_NAME} WHERE projectId=${escape(
          projectId,
        )} AND createdAt >= '${formatClickhouseDate(startDate)}' ${
          endDate ? `AND createdAt < '${formatClickhouseDate(endDate)}'` : ''
        }
        ${filterQueries || ''};`,
        format: 'JSONEachRow',
      });
      const result = (await resultSet.json()) as Array<any>;
      if (result.length === 0) {
        return null;
      }

      const firstResult = result[0];
      return Number(firstResult['users']);
    },
  ),
  getMostVisitedPages: withSpan('getMostVisitedPages', async (projectId: bigint, filterOptions: FilterOptions) => {
    const { startDate, endDate, filterQueries, filterConfig } = filterOptions;
    const pageFilterQueries = buildPageFilterQueries(filterConfig);

    const resultSet = await clickhouseClient.query({
      query: `SELECT origin, pathname, count() as pageViews, count(distinct userId) as users from ${TABLE_NAME} WHERE projectId=${escape(
        projectId,
      )} AND isPageView = 1 AND createdAt >= '${formatClickhouseDate(startDate)}' 
      ${endDate ? `AND createdAt < '${formatClickhouseDate(endDate)}'` : ''}
      ${pageFilterQueries ? ` AND (${pageFilterQueries}) ` : ''}
      ${filterQueries || ''} GROUP BY origin, pathname ORDER BY users DESC, pageViews DESC;`,
      format: 'JSONEachRow',
    });
    const result = (await resultSet.json()) as Array<any>;
    return result.map((row) => ({
      origin: row.origin as string,
      pathname: row.pathname as string,
      pageViews: Number(row.pageViews),
      users: Number(row.users),
    }));
  }),
  getBrowsers: async (projectId: bigint, filterOptions: Omit<FilterOptions, 'timeSpan'>) => {
    const { startDate, endDate, filterQueries, filterConfig } = filterOptions;
    const browserFilterQueries = buildBrowserFilterQueries(filterConfig);

    const resultSet = await clickhouseClient.query({
      query: `SELECT clientName, count(distinct userId) as users from ${TABLE_NAME} WHERE projectId=${escape(
        projectId,
      )} AND isPageView = 1 AND clientType = 'browser' AND createdAt >= '${formatClickhouseDate(startDate)}' 
      ${endDate ? `AND createdAt < '${formatClickhouseDate(endDate)}'` : ''}
      ${browserFilterQueries ? ` AND (${browserFilterQueries}) ` : ''}
      ${filterQueries || ''} GROUP BY clientName ORDER BY users DESC;`,
      format: 'JSONEachRow',
    });
    const result = (await resultSet.json()) as Array<any>;
    return result.map((row) => ({
      browserName: row.clientName as string,
      users: Number(row.users),
    }));
  },
  getDevices: async (projectId: bigint, filterOptions: Omit<FilterOptions, 'timeSpan'>) => {
    const { startDate, endDate, filterQueries, filterConfig } = filterOptions;
    const deviceFilterQueries = buildDeviceFilterQueries(filterConfig);

    const resultSet = await clickhouseClient.query({
      query: `SELECT deviceType, count(distinct userId) as users from ${TABLE_NAME} WHERE projectId=${escape(
        projectId,
      )} AND isPageView = 1 AND clientType = 'browser' AND createdAt >= '${formatClickhouseDate(startDate)}' 
      ${endDate ? `AND createdAt < '${formatClickhouseDate(endDate)}'` : ''}
      ${deviceFilterQueries ? ` AND (${deviceFilterQueries}) ` : ''}
      ${filterQueries || ''} GROUP BY deviceType ORDER BY users DESC;`,
      format: 'JSONEachRow',
    });
    const result = (await resultSet.json()) as Array<any>;
    return result.map((row) => ({
      deviceType: row.deviceType as string,
      users: Number(row.users),
    }));
  },
  getOperatingSystems: async (projectId: bigint, filterOptions: Omit<FilterOptions, 'timeSpan'>) => {
    const { startDate, endDate, filterQueries, filterConfig } = filterOptions;
    const osFilterQueries = buildOsFilterQueries(filterConfig);

    const resultSet = await clickhouseClient.query({
      query: `SELECT osName, count(distinct userId) as users from ${TABLE_NAME} WHERE projectId=${escape(
        projectId,
      )} AND isPageView = 1 AND clientType = 'browser' AND createdAt >= '${formatClickhouseDate(startDate)}' 
      ${endDate ? `AND createdAt < '${formatClickhouseDate(endDate)}'` : ''}
      ${osFilterQueries ? ` AND (${osFilterQueries}) ` : ''}
      ${filterQueries || ''} GROUP BY osName ORDER BY users DESC;`,
      format: 'JSONEachRow',
    });
    const result = (await resultSet.json()) as Array<any>;
    return result.map((row) => ({
      osName: row.osName as string,
      users: Number(row.users),
    }));
  },
  getEvents: withSpan('getEvents', async (projectId: bigint, filterOptions: FilterOptions) => {
    const { startDate, endDate, filterConfig, filterQueries } = filterOptions;
    const eventFilterQueries = buildEventFilterQueries(filterConfig);

    const resultSet = await clickhouseClient.query({
      query: `SELECT name, count() as count, count(distinct userId) as users from ${TABLE_NAME} WHERE projectId=${escape(
        projectId,
      )} AND isPageView <> 1 AND createdAt >= '${formatClickhouseDate(startDate)}' 
      ${endDate ? `AND createdAt < '${formatClickhouseDate(endDate)}'` : ''}
      ${eventFilterQueries ? `AND (${eventFilterQueries})` : ''}
      ${filterQueries || ''} GROUP BY name ORDER BY users DESC, count DESC;`,
      format: 'JSONEachRow',
    });
    const result = (await resultSet.json()) as Array<any>;
    return result.map((row) => ({
      name: row.name as string,
      count: Number(row.count),
      users: Number(row.users),
    }));
  }),
  getEventsTimeSeries: withSpan('getEventsTimeSeries', async (projectId: bigint, filterOptions: FilterOptions) => {
    const { timeSpan, startDate, endDate, filterQueries, filterConfig } = filterOptions;
    const eventFilterQueries = buildEventFilterQueries(filterConfig);

    const resultSet = await clickhouseClient.query({
      query: `SELECT count(), ${formatDateExpression(
        { timeSpan, startDate, endDate },
        'createdAt',
      )} as date from ${TABLE_NAME} WHERE projectId=${escape(
        projectId,
      )} AND isPageView <> 1 AND createdAt >= '${formatClickhouseDate(startDate)}' ${
        endDate ? `AND createdAt < '${formatClickhouseDate(endDate)}'` : ''
      }
      ${eventFilterQueries ? `AND (${eventFilterQueries})` : ''}
      ${filterQueries || ''} GROUP BY date;`,
      format: 'JSONEachRow',
    });
    const result = (await resultSet.json()) as Array<any>;
    if (result.length === 0) {
      return null;
    }

    return result.map((row) => ({
      count: Number(row['count()']),
      date: row['date'],
    }));
  }),
  queryApiMetricRows: withSpan(
    'queryApiMetricRows',
    async (input: {
      metric: 'users' | 'pageviews' | 'events';
      projectId: bigint;
      startDate: Date;
      endDate?: Date;
      grouping: MetricsQueryGrouping;
      filterQueries: string;
      filterConfig?: IFilterConfig;
    }) => {
      const { metric, projectId, startDate, endDate, grouping, filterQueries, filterConfig } = input;
      const groupExpression = getMetricsGroupExpression(grouping, 'event');
      if (!groupExpression) {
        return [];
      }

      const metricExpression = getApiEventMetricExpression(metric);
      const groupingConstraint =
        grouping.kind === 'event_prop'
          ? `AND isPageView <> 1 AND JSONExtractString(customData, ${escape(grouping.property ?? '')}) <> ''`
          : grouping.kind === 'field' && grouping.token === 'page:origin'
            ? "AND isPageView = 1 AND origin <> ''"
            : grouping.kind === 'field' && grouping.token === 'page:path'
              ? "AND isPageView = 1 AND pathname <> ''"
              : grouping.kind === 'field' && grouping.token === 'event:name'
                ? "AND isPageView <> 1 AND name <> ''"
                : '';

      const applyDirectEventFilters =
        metric === 'events' ||
        ((grouping.kind === 'field' || grouping.kind === 'event_prop') && grouping.token.startsWith('event:'));
      const eventFilterQueries = applyDirectEventFilters && filterConfig ? buildEventFilterQueries(filterConfig) : '';

      const applyDirectPageFilters =
        metric === 'pageviews' || (grouping.kind === 'field' && grouping.token.startsWith('page:'));
      const pageFilterQueries = applyDirectPageFilters && filterConfig ? buildPageFilterQueries(filterConfig) : '';

      const resultSet = await clickhouseClient.query({
        query: `
      SELECT ${groupExpression} as groupKey, ${metricExpression} as metricValue
      FROM ${TABLE_NAME}
      ${getMetricsGroupJoin(grouping, projectId)}
      WHERE projectId = ${escape(projectId)}
        AND createdAt >= '${formatClickhouseDate(startDate)}'
        ${endDate ? `AND createdAt < '${formatClickhouseDate(endDate)}'` : ''}
        ${groupingConstraint}
        ${eventFilterQueries ? `AND (${eventFilterQueries})` : ''}
        ${pageFilterQueries ? `AND (${pageFilterQueries})` : ''}
        ${filterQueries || ''}
      GROUP BY groupKey
    `,
        format: 'JSONEachRow',
      });

      const rows = (await resultSet.json()) as Array<{ groupKey: string; metricValue: number | string }>;
      return rows.map((row) => ({
        groupKey: String(row.groupKey ?? ''),
        value: Number(row.metricValue),
      }));
    },
  ),
  queryApiBounceRateRows: withSpan(
    'queryApiBounceRateRows',
    async (input: {
      projectId: bigint;
      startDate: Date;
      endDate?: Date;
      grouping: MetricsQueryGrouping;
      filterQueries: string;
    }) => {
      const { projectId, startDate, endDate, grouping, filterQueries } = input;
      const groupExpression = getMetricsGroupExpression(grouping, 'event');
      if (!groupExpression) {
        return [];
      }

      const resultSet = await clickhouseClient.query({
        query: `
      WITH sessions AS (
        SELECT
          sessionId,
          ${groupExpression} as groupKey,
          count() as pageViews
        FROM ${TABLE_NAME}
        ${getMetricsGroupJoin(grouping, projectId)}
        WHERE projectId = ${escape(projectId)}
          AND isPageView = 1
          AND createdAt >= '${formatClickhouseDate(startDate)}'
          ${endDate ? `AND createdAt < '${formatClickhouseDate(endDate)}'` : ''}
          ${filterQueries || ''}
        GROUP BY sessionId, groupKey
      )
      SELECT
        groupKey,
        if(count() = 0, 0, ${BOUNCE_RATE_CALCULATION_QUERY}) as metricValue
      FROM sessions
      GROUP BY groupKey
    `,
        format: 'JSONEachRow',
      });

      const rows = (await resultSet.json()) as Array<{ groupKey: string; metricValue: number | string }>;
      return rows.map((row) => ({
        groupKey: String(row.groupKey ?? ''),
        value: Number(row.metricValue),
      }));
    },
  ),
  getBounceRateTimeSeries: withSpan(
    'getBounceRateTimeSeries',
    async (projectId: bigint, filterOptions: FilterOptions) => {
      const { timeSpan, startDate, endDate, filterQueries } = filterOptions;

      const resultSet = await clickhouseClient.query({
        query: `
        WITH 
        sessions AS (
          SELECT 
            sessionId,
            ${formatDateExpression({ timeSpan, startDate, endDate }, 'createdAt')} as date,
            count() as pageViews
          FROM ${TABLE_NAME}
          WHERE projectId=${escape(projectId)} 
            AND isPageView = 1 
            AND createdAt >= '${formatClickhouseDate(startDate)}'
            ${endDate ? `AND createdAt < '${formatClickhouseDate(endDate)}'` : ''}
            ${filterQueries || ''}
          GROUP BY sessionId, date
        )
        SELECT 
          date,
          countIf(pageViews = 1) as bounces,
          count() as totalSessions,
          ${BOUNCE_RATE_CALCULATION_QUERY} as bounceRate
        FROM sessions
        GROUP BY date
        ORDER BY date;`,
        format: 'JSONEachRow',
      });
      const result = (await resultSet.json()) as Array<any>;
      if (result.length === 0) {
        return null;
      }

      return result.map((row) => ({
        date: row.date,
        count: Number(row.bounceRate),
        bounces: Number(row.bounces),
        totalSessions: Number(row.totalSessions),
      }));
    },
  ),

  /**
   * Analyze user progression through configured funnel steps using ClickHouse's windowFunnel
   * @param projectId - The project ID
   * @param steps - Array of funnel steps, each containing either pageview or event criteria
   * @param startDate - Start date for Step 1 cohort entry
   * @param endDate - Optional end date for Step 1 cohort entry, else evaluates until now
   * @param conversionWindow - Maximum time allowed from Step 1 to the final step (defaults to 30 days)
   * @param filterQueries - Optional filter queries to apply
   */
  getFunnelResults: async (
    projectId: bigint,
    steps: Array<FunnelStep>,
    startDate: Date,
    endDate?: Date,
    conversionWindow?: FunnelConversionWindow,
    filterQueries?: string,
  ) => {
    const stepConditions = buildFunnelStepConditions(steps, projectId);
    const funnelSubquery = buildWindowFunnelSubquery(
      projectId,
      stepConditions,
      startDate,
      endDate,
      conversionWindow,
      filterQueries,
    );

    const resultSet = await clickhouseClient.query({
      query: `
      WITH funnel_data AS (${funnelSubquery})
      SELECT 
        stage as funnelStage,
        COUNT(*) as userCount
      FROM (
        SELECT 
          userId,
          maxStage,
          arrayJoin(range(1, maxStage + 1)) as stage
        FROM funnel_data
        WHERE maxStage > 0
      )
      GROUP BY stage
      ORDER BY stage`,
      format: 'JSONEachRow',
    });

    const result = (await resultSet.json()) as Array<any>;
    return result.map((row) => ({
      funnelStage: Number(row.funnelStage),
      userCount: Number(row.userCount),
    }));
  },
  getUsagePerProject: withSpan(
    'getUsagePerProject',
    async (projectIds: Array<string>, startDate: Date, endDate: Date) => {
      const resultSet = await clickhouseClient.query({
        query: `SELECT projectId, count() as events from ${FINAL_TABLE_NAME} WHERE projectId IN (${projectIds
          .map((id) => escape(id))
          .join(',')}) 
        AND createdAt >= toStartOfDay(parseDateTimeBestEffortOrNull('${formatClickhouseDate(startDate)}'))
        AND createdAt < toStartOfDay(parseDateTimeBestEffortOrNull('${formatClickhouseDate(
          endDate,
        )}')) GROUP BY projectId`,
        format: 'JSONEachRow',
      });

      const result = (await resultSet.json()) as Array<any>;
      return result.map((row) => ({
        projectId: row.projectId,
        events: Number(row.events),
      }));
    },
  ),

  insert: async (events: Array<ClickhouseEvent>) => {
    if (events.length === 0) return;
    // Initial inserts always write revision = 1: job retries deduplicate cleanly against revision 1,
    // and a late retry of an already-merged event (revision > 1) cannot overwrite its moved state.
    await clickhouseInsert({
      table: TABLE_NAME,
      settings: ingestionInsertSettings(),
      values: events.map((event) => ({ ...event, revision: '1' })),
    });
  },
  /**
   * Moves events to another user or session by inserting a higher revision for each moved event.
   * Because `(projectId, createdAt, id)` is immutable, the new revision shares the same partition
   * and sorting key as the previous revision and atomically replaces it under ReplacingMergeTree.
   * Retrying a batch is idempotent: each event's revision strictly exceeds its prior revision,
   * and a re-read on retry skips events that have already moved.
   */
  moveEvents: async (moves: Array<{ from: EventRevisionRow; to: ClickhouseEvent }>) => {
    if (moves.length === 0) return;
    // Small enough to stay within a single ClickHouse insert block even with large customData/headers.
    const BATCH_SIZE = 2_000;
    for (let offset = 0; offset < moves.length; offset += BATCH_SIZE) {
      await clickhouseInsert({
        table: TABLE_NAME,
        values: moves.slice(offset, offset + BATCH_SIZE).map(({ from, to }) => ({
          ...to,
          revision: String(from.revision + BigInt(1)),
        })),
      });
    }
  },
  getEventCountsByDay: async (props: {
    projectId: bigint;
    userId: bigint;
    startDate: Date;
  }): Promise<Array<{ createdAt: string; count: number }>> => {
    const { projectId, userId, startDate } = props;

    const resultSet = await clickhouseClient.query({
      query: `
        SELECT toDate(createdAt) as date, count() as count
        FROM ${currentUserEventRows(projectId, userId, {
          startDate,
          columns: 'userId, createdAt',
        })}
        GROUP BY date
        ORDER BY date ASC
      `,
      format: 'JSONEachRow',
    });

    const result = (await resultSet.json()) as Array<{ date: string; count: number }>;
    return result.map((row) => ({
      createdAt: row.date,
      count: Number(row.count),
    }));
  },
  getEventCountsByDayForUsers: async (props: {
    projectId: bigint;
    userIds: Array<bigint>;
    startDate: Date;
    eventFilter?: IEventFilter;
  }): Promise<Array<{ userId: string; createdAt: string; count: number }>> => {
    const { projectId, userIds, startDate, eventFilter } = props;
    if (userIds.length === 0) {
      return [];
    }

    // Matches the event filtering used when sorting users by last fired event
    const eventFilterQueries = eventFilter
      ? buildEventFilterQueries({ operator: 'and', filters: [eventFilter] })
      : undefined;
    const eventFilterClause = eventFilter
      ? `${eventFilterQueries ? `AND (${eventFilterQueries})` : ''} AND isPageView <> 1`
      : '';

    const resultSet = await clickhouseClient.query({
      query: `
        SELECT userId, toDate(createdAt) as date, count() as count
        FROM ${currentUserEventRows(projectId, userIds, {
          startDate,
          immutableFilter: eventFilterClause,
          columns: 'userId, createdAt',
        })}
        GROUP BY userId, date
      `,
      format: 'JSONEachRow',
    });

    const result = (await resultSet.json()) as Array<{ userId: string; date: string; count: number }>;
    return result.map((row) => ({
      userId: String(row.userId),
      createdAt: row.date,
      count: Number(row.count),
    }));
  },
  getEventProperties: withSpan(
    'getEventProperties',
    async (projectId: bigint, eventNames: string[], filterOptions: Omit<FilterOptions, 'timeSpan'>) => {
      const { startDate, endDate, filterQueries, filterConfig } = filterOptions;
      const eventFilterQueries = buildEventFilterQueries(filterConfig);

      const resultSet = await clickhouseClient.query({
        query: `
          SELECT
            name as eventName,
            arrayJoin(JSONExtractKeys(customData)) as property,
            count() as count,
            count(distinct userId) as users
          FROM ${TABLE_NAME}
          WHERE projectId = ${escape(projectId)}
            AND name IN (${escape(eventNames)})
            AND createdAt >= '${formatClickhouseDate(startDate)}'
            ${endDate ? `AND createdAt < '${formatClickhouseDate(endDate)}'` : ''}
            AND isPageView <> 1
            ${eventFilterQueries ? `AND (${eventFilterQueries})` : ''}
            ${filterQueries || ''}
          GROUP BY eventName, property
          ORDER BY eventName, count DESC, property
        `,
        format: 'JSONEachRow',
      });

      const result = (await resultSet.json()) as Array<any>;
      return result.map((row) => ({
        eventName: row.eventName as string,
        name: row.property as string,
        count: Number(row.count),
        users: Number(row.users),
      }));
    },
  ),
  getPropertyValues: withSpan(
    'getPropertyValues',
    async (projectId: bigint, eventName: string, property: string, filterOptions: Omit<FilterOptions, 'timeSpan'>) => {
      const { startDate, endDate, filterQueries, filterConfig } = filterOptions;
      const eventFilterQueries = buildEventFilterQueries(filterConfig);

      const resultSet = await clickhouseClient.query({
        query: `
          SELECT 
            JSONExtractString(customData, ${escape(property)}) as value,
            count() as count,
            count(distinct userId) as users
          FROM ${TABLE_NAME}
          WHERE projectId = ${escape(projectId)}
            AND name = ${escape(eventName)}
            AND createdAt >= '${formatClickhouseDate(startDate)}'
            ${endDate ? `AND createdAt < '${formatClickhouseDate(endDate)}'` : ''}
            AND isPageView <> 1
            AND JSONHas(customData, ${escape(property)})
            ${eventFilterQueries ? `AND (${eventFilterQueries})` : ''}
            ${filterQueries || ''}
          GROUP BY value
          ORDER BY count DESC
        `,
        format: 'JSONEachRow',
      });

      const result = (await resultSet.json()) as Array<any>;
      return result.map((row) => ({
        name: row.value as string,
        count: Number(row.count),
        users: Number(row.users),
      }));
    },
  ),
  getEventPropertiesAndValues: withSpan(
    'getEventPropertiesAndValues',
    async (projectId: bigint, eventName: string, startDate: Date, operator: z.infer<typeof stringOperatorsSchema>) => {
      const eventNameCondition = buildStringFilterQuery('name', { operator, value: eventName });

      // Raw read (no FINAL): customData, name, isPageView and createdAt are immutable and event_v2
      // has no tombstones, so distinct (property, value) pairs are identical across revisions.
      const resultSet = await clickhouseClient.query({
        query: `
          SELECT
            arrayJoin(JSONExtractKeys(customData)) as property,
            JSONExtractString(customData, property) as value
          FROM ${TABLE_NAME}
          WHERE projectId = ${escape(projectId)}
            ${eventNameCondition ? `AND ${eventNameCondition}` : ''}
            AND createdAt >= '${formatClickhouseDate(startDate)}'
            AND isPageView <> 1
            AND JSONLength(customData) > 0
          GROUP BY property, value
          ORDER BY property, value
        `,
        format: 'JSONEachRow',
      });

      const result = (await resultSet.json()) as Array<any>;
      // Group by property
      const grouped: Record<string, string[]> = {};
      for (const row of result) {
        if (!grouped[row.property]) grouped[row.property] = [];
        grouped[row.property].push(row.value);
      }
      return grouped;
    },
  ),

  getLatestEventsByProjectId: withSpan(
    'getLatestEventsByProjectId',
    async (props: {
      projectId: bigint;
      limit?: number;
      cursor?: string;
      startDate?: Date;
      endDate?: Date;
      filterConfig?: IFilterConfig;
    }): Promise<Array<ClickhouseEvent>> => {
      const { projectId, limit = EVENT_LIMIT, cursor, startDate, endDate, filterConfig } = props;

      const cursorClause = cursor ? `AND createdAt < ${escape(cursor)}` : '';

      // Build filter queries using the existing filter system
      const { filterQueries } = filterConfig
        ? getEventFilterQueries({
            filterConfig,
          })
        : { filterQueries: '' };

      const resultSet = await clickhouseClient.query({
        query: `
          SELECT e.*, usr.avatarUrl as avatarUrl
          FROM (
            SELECT ${EVENT_KEY_SELECTOR}
            FROM ${FINAL_TABLE_NAME}
            WHERE projectId = ${escape(projectId)}
              AND isPageView <> 1
              ${cursorClause}
              ${startDate ? `AND createdAt >= '${formatClickhouseDate(startDate)}'` : ''}
              ${endDate ? `AND createdAt < '${formatClickhouseDate(endDate)}'` : ''}
              ${filterQueries || ''}
            ORDER BY createdAt DESC
            LIMIT ${escape(limit)}
          ) e
          LEFT ANY JOIN (
            SELECT id, argMax(avatarUrl, updatedAt) as avatarUrl
            FROM user
            WHERE projectId = ${escape(projectId)}
            GROUP BY id
            HAVING argMax(deleted, updatedAt) = 0
          ) usr ON e.userId = usr.id
          ORDER BY e.createdAt DESC`,
        format: 'JSONEachRow',
      });

      const rows = (await resultSet.json()) as Array<any>;
      return rows.map((event) => ({ ...mapRowToEvent(event), userAvatarUrl: event.avatarUrl }));
    },
  ),

  /**
   * Get funnel progress for a specific user
   * Returns which funnels the user has completed (started first step)
   */
  getUserFunnelProgress: async (
    projectId: bigint,
    userId: bigint,
    funnels: Array<{ id: string; name: string; steps: FunnelStep[]; conversionWindow?: FunnelConversionWindow }>,
    startDate?: Date,
    endDate?: Date,
  ): Promise<Array<{ funnelId: string; funnelName: string; completedStep: number; totalSteps: number }>> => {
    if (funnels.length === 0) return [];

    const now = new Date();
    let maxScanEndDate = endDate;
    if (endDate) {
      for (const funnel of funnels) {
        const { scanEndDate } = resolveFunnelWindow({
          conversionWindow: funnel.conversionWindow,
          endDate,
          stepCount: funnel.steps.length,
          now,
        });
        if (scanEndDate && (!maxScanEndDate || scanEndDate.getTime() > maxScanEndDate.getTime())) {
          maxScanEndDate = scanEndDate;
        }
      }
    }

    const userEventsSource = currentUserEventRows(projectId, userId, {
      startDate,
      endDate: maxScanEndDate,
      columns: 'projectId, userId, createdAt, isPageView, name, pathname, origin, urlHash, customData',
    });

    const results = await Promise.all(
      funnels.map(async (funnel) => {
        const stepConditions = buildFunnelStepConditions(funnel.steps, projectId);

        const funnelSubquery = buildWindowFunnelSubquery(
          projectId,
          stepConditions,
          startDate,
          endDate,
          funnel.conversionWindow,
          undefined,
          userEventsSource,
          now,
        );

        const resultSet = await clickhouseClient.query({
          query: `
            WITH funnel_data AS (${funnelSubquery})
            SELECT 
              userId,
              maxStage as completedStep
            FROM funnel_data
            WHERE userId = ${escape(userId)}
            AND maxStage > 0
          `,
          format: 'JSONEachRow',
        });

        const result = (await resultSet.json()) as Array<{ userId: string; completedStep: number }>;

        if (result.length > 0) {
          return {
            funnelId: funnel.id,
            funnelName: funnel.name,
            completedStep: result[0].completedStep,
            totalSteps: funnel.steps.length,
          };
        }

        return null;
      }),
    );

    return results.filter((result): result is NonNullable<typeof result> => result !== null);
  },
};
