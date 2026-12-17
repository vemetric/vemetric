import { formatClickhouseDate } from '@vemetric/common/date';
import type { IFilterConfig } from '@vemetric/common/filters';
import type { FunnelStep } from '@vemetric/common/funnel';
import { escape } from 'sqlstring';
import { buildBrowserFilterQuery } from './browser-filter';
import { buildDeviceFilterQuery } from './device-filter';
import { buildEventFilterQuery } from './event-filter';
import { buildFirstVisitFilterQuery } from './first-visit-filter';
import { buildFunnelFilterQuery } from './funnel-filter';
import { buildLocationFilterQuery } from './location-filter';
import { buildOsFilterQuery } from './os-filter';
import { buildPageFilterQuery } from './page-filter';
import { buildReferrerFilterQuery, buildReferrerTypeFilterQuery, buildReferrerUrlFilterQuery } from './referrer-filter';
import { buildUserFilterQuery } from './user-filter';
import { buildUtmTagsFilterQuery } from './utm-tags-filter';
import { EVENT_TABLE_NAME } from '../../consts';
import { currentSessionRows, sessionRows } from '../../models/session';

export const getUserFilterQueries = (props: {
  filterConfig: IFilterConfig;
  projectId: bigint;
  startDate?: Date;
  endDate?: Date;
  funnelsData?: Map<string, FunnelStep[]>;
}) => {
  const { filterConfig, projectId, startDate, endDate, funnelsData } = props;

  if (!filterConfig) {
    return {
      filterQueries: '',
    };
  }

  const userIdQueries: string[] = [];

  filterConfig.filters.forEach((filter) => {
    switch (filter.type) {
      case 'page': {
        const filterQuery = buildPageFilterQuery(filter);
        if (!filterQuery) {
          return;
        }

        userIdQueries.push(`
            (SELECT DISTINCT userId
              FROM ${EVENT_TABLE_NAME}
              WHERE projectId=${escape(projectId)}
                AND isPageView=1
                AND ${filterQuery}
                ${startDate ? `AND createdAt >= '${formatClickhouseDate(startDate)}'` : ''}
                ${endDate ? `AND createdAt < '${formatClickhouseDate(endDate)}'` : ''}
              GROUP BY userId
              HAVING count() >= 1)`);
        break;
      }
      case 'event': {
        const filterQuery = buildEventFilterQuery(filter);
        if (!filterQuery) {
          return;
        }

        userIdQueries.push(`
          (SELECT DISTINCT userId
            FROM ${EVENT_TABLE_NAME}
            WHERE projectId=${escape(projectId)}
              AND isPageView <> 1
              AND ${filterQuery}
              ${startDate ? `AND createdAt >= '${formatClickhouseDate(startDate)}'` : ''}
              ${endDate ? `AND createdAt < '${formatClickhouseDate(endDate)}'` : ''}
            GROUP BY userId
            HAVING count() >= 1)`);
        break;
      }
      case 'user': {
        const filterQuery = buildUserFilterQuery(filter);
        if (!filterQuery) {
          return;
        }

        userIdQueries.push(`
          (SELECT DISTINCT userId
            FROM ${EVENT_TABLE_NAME}
            WHERE projectId=${escape(projectId)}
              AND ${filterQuery}
              ${startDate ? `AND createdAt >= '${formatClickhouseDate(startDate)}'` : ''}
              ${endDate ? `AND createdAt < '${formatClickhouseDate(endDate)}'` : ''}
            GROUP BY userId
            HAVING count() >= 1)`);
        break;
      }
      case 'location': {
        const filterQuery = buildLocationFilterQuery(filter);
        if (!filterQuery) {
          return;
        }

        userIdQueries.push(`
            (SELECT DISTINCT userId
              FROM ${sessionRows(projectId, { startDate, endDate })}
              WHERE ${filterQuery}
              GROUP BY userId
              HAVING count() >= 1)`);
        break;
      }
      case 'browser': {
        const filterQuery = buildBrowserFilterQuery(filter);
        if (!filterQuery) {
          return;
        }

        userIdQueries.push(`
          (SELECT DISTINCT userId
            FROM ${EVENT_TABLE_NAME}
            WHERE projectId=${escape(projectId)}
              AND ${filterQuery}
              ${startDate ? `AND createdAt >= '${formatClickhouseDate(startDate)}'` : ''}
              ${endDate ? `AND createdAt < '${formatClickhouseDate(endDate)}'` : ''}
            GROUP BY userId
            HAVING count() >= 1)`);
        break;
      }
      case 'device': {
        const filterQuery = buildDeviceFilterQuery(filter);
        if (!filterQuery) {
          return;
        }

        userIdQueries.push(`
          (SELECT DISTINCT userId
            FROM ${EVENT_TABLE_NAME}
            WHERE projectId=${escape(projectId)}
              AND ${filterQuery}
              ${startDate ? `AND createdAt >= '${formatClickhouseDate(startDate)}'` : ''}
              ${endDate ? `AND createdAt < '${formatClickhouseDate(endDate)}'` : ''}
            GROUP BY userId
            HAVING count() >= 1)`);
        break;
      }
      case 'os': {
        const filterQuery = buildOsFilterQuery(filter);
        if (!filterQuery) {
          return;
        }

        userIdQueries.push(`
          (SELECT DISTINCT userId
            FROM ${EVENT_TABLE_NAME}
            WHERE projectId=${escape(projectId)}
              AND ${filterQuery}
              ${startDate ? `AND createdAt >= '${formatClickhouseDate(startDate)}'` : ''}
              ${endDate ? `AND createdAt < '${formatClickhouseDate(endDate)}'` : ''}
            GROUP BY userId
            HAVING count() >= 1)`);
        break;
      }
      case 'referrer': {
        const filterQuery = buildReferrerFilterQuery(filter);
        if (!filterQuery) {
          return;
        }

        userIdQueries.push(`
            (SELECT DISTINCT userId
              FROM ${sessionRows(projectId, { startDate, endDate })}
              WHERE ${filterQuery}
              GROUP BY userId
              HAVING count() >= 1)`);
        break;
      }
      case 'referrerUrl': {
        const filterQuery = buildReferrerUrlFilterQuery(filter);
        if (!filterQuery) {
          return;
        }

        userIdQueries.push(`
            (SELECT DISTINCT userId
              FROM ${sessionRows(projectId, { startDate, endDate })}
              WHERE ${filterQuery}
              GROUP BY userId
              HAVING count() >= 1)`);
        break;
      }
      case 'referrerType': {
        const filterQuery = buildReferrerTypeFilterQuery(filter);
        if (!filterQuery) {
          return;
        }

        userIdQueries.push(`
            (SELECT DISTINCT userId
              FROM ${sessionRows(projectId, { startDate, endDate })}
              WHERE ${filterQuery}
              GROUP BY userId
              HAVING count() >= 1)`);
        break;
      }
      case 'utmTags': {
        const filterQuery = buildUtmTagsFilterQuery(filter);
        if (!filterQuery) {
          return;
        }

        userIdQueries.push(`
            (SELECT DISTINCT userId
              FROM ${sessionRows(projectId, { startDate, endDate })}
              WHERE ${filterQuery}
              GROUP BY userId
              HAVING count() >= 1)`);
        break;
      }
      case 'funnel': {
        if (!funnelsData) {
          return;
        }

        const funnelSteps = funnelsData.get(filter.id);
        if (!funnelSteps || !funnelSteps[filter.step]) {
          return;
        }

        const filterQuery = buildFunnelFilterQuery(filter, projectId, funnelSteps, startDate, endDate);
        if (!filterQuery) {
          return;
        }

        userIdQueries.push(`
          (SELECT DISTINCT userId
            FROM ${EVENT_TABLE_NAME}
            WHERE projectId=${escape(projectId)}
              AND ${filterQuery}
              ${startDate ? `AND createdAt >= '${formatClickhouseDate(startDate)}'` : ''}
              ${endDate ? `AND createdAt < '${formatClickhouseDate(endDate)}'` : ''}
            GROUP BY userId)`);
        break;
      }
      case 'firstVisit': {
        const identifiedFilterQuery = buildFirstVisitFilterQuery(filter, (col) => `argMax(${col}, updatedAt)`);
        const anonymousFilterQuery = buildFirstVisitFilterQuery(filter, (col) => `argMin(${col}, startedAt)`);
        if (!identifiedFilterQuery || !anonymousFilterQuery) {
          return;
        }

        // Identified users: all-time first visit from `user` (predicates in HAVING on argMax(..., updatedAt) so
        // ReplacingMergeTree revisions and soft deletes are resolved accurately).
        // Anonymous users: earliest non-deleted session in the selected date range from `session_v3` (partition-pruned
        // by startedAt, excluding any userId that already has a `user` row so identified users are evaluated solely by
        // their authoritative all-time first visit).
        userIdQueries.push(`
          (SELECT userId FROM (
            SELECT id AS userId
            FROM user
            WHERE projectId=${escape(projectId)}
            GROUP BY id
            HAVING argMax(deleted, updatedAt) = 0
              AND ${identifiedFilterQuery}
            UNION DISTINCT
            SELECT userId
            FROM ${currentSessionRows(projectId, { startDate, endDate })}
            WHERE (userIdentifier IS NULL OR userIdentifier = '')
              AND userId NOT IN (
                SELECT id
                FROM user
                WHERE projectId=${escape(projectId)}
              )
            GROUP BY userId
            HAVING ${anonymousFilterQuery}
          ))`);
        break;
      }
    }
  });

  let userFilterQueries = '';
  if (userIdQueries.length > 0) {
    if (filterConfig.operator === 'and') {
      userFilterQueries = `(userId IN (${userIdQueries.join(' INTERSECT ')}))`;
    } else {
      userFilterQueries = `(userId IN (${userIdQueries.join(' UNION DISTINCT ')}))`;
    }
  }

  return {
    filterQueries: userFilterQueries.trim() ? `AND (${userFilterQueries})` : '',
  };
};

export const getEventFilterQueries = (props: { filterConfig: IFilterConfig }) => {
  const { filterConfig } = props;

  if (!filterConfig) {
    return {
      filterQueries: '',
    };
  }

  const eventFilterQueries: string[] = [];

  filterConfig.filters.forEach((filter) => {
    switch (filter.type) {
      case 'event': {
        const filterQuery = buildEventFilterQuery(filter);
        if (!filterQuery) {
          return;
        }

        eventFilterQueries.push(filterQuery);
        break;
      }
      case 'page': {
        const filterQuery = buildPageFilterQuery(filter);
        if (!filterQuery) {
          return;
        }

        eventFilterQueries.push(`(isPageView = 1 AND ${filterQuery})`);
        break;
      }
      case 'user': {
        const filterQuery = buildUserFilterQuery(filter);
        if (!filterQuery) {
          return;
        }

        eventFilterQueries.push(filterQuery);
        break;
      }
      case 'location': {
        const filterQuery = buildLocationFilterQuery(filter);
        if (!filterQuery) {
          return;
        }

        eventFilterQueries.push(filterQuery);
        break;
      }
      case 'browser': {
        const filterQuery = buildBrowserFilterQuery(filter);
        if (!filterQuery) {
          return;
        }

        eventFilterQueries.push(filterQuery);
        break;
      }
      case 'device': {
        const filterQuery = buildDeviceFilterQuery(filter);
        if (!filterQuery) {
          return;
        }

        eventFilterQueries.push(filterQuery);
        break;
      }
      case 'os': {
        const filterQuery = buildOsFilterQuery(filter);
        if (!filterQuery) {
          return;
        }

        eventFilterQueries.push(filterQuery);
        break;
      }
    }
  });

  return {
    filterQueries:
      eventFilterQueries.length > 0
        ? 'AND (' + eventFilterQueries.join(` ${filterConfig.operator === 'and' ? 'AND' : 'OR'} `) + ')'
        : '',
  };
};
