import { formatClickhouseDate } from '@vemetric/common/date';
import {
  DEFAULT_FUNNEL_CONVERSION_WINDOW,
  FUNNEL_CONVERSION_WINDOW_DATA,
  normalizeFunnelConversionWindow,
  type FunnelConversionWindow,
  type FunnelStep,
} from '@vemetric/common/funnel';
import { escape } from 'sqlstring';
import { EVENT_FINAL_TABLE_NAME } from '../consts';
import { buildEventFilterQuery } from './filters/event-filter';
import { buildPageFilterQuery } from './filters/page-filter';

// Safe bounded window for "unlimited" (20 years in seconds) so windowFunnel(window)(toDateTime(createdAt), ...)
// never risks UInt32 timestamp addition overflow.
export const UNLIMITED_FUNNEL_WINDOW_SECONDS = 20 * 365 * 24 * 60 * 60;

export function getFunnelConversionWindowSeconds(conversionWindow?: FunnelConversionWindow | string | null): number {
  const normalized = normalizeFunnelConversionWindow(conversionWindow);
  return FUNNEL_CONVERSION_WINDOW_DATA[normalized].seconds ?? UNLIMITED_FUNNEL_WINDOW_SECONDS;
}

/**
 * Builds step condition queries for funnel analysis
 */
export const buildFunnelStepConditions = (steps: FunnelStep[], projectId: bigint): string[] => {
  return steps.map((step) => {
    const conditions = [`projectId = ${escape(projectId)}`];

    if (step.filter.type === 'page') {
      conditions.push('isPageView = 1');
      const pageFilterQuery = buildPageFilterQuery(step.filter);
      if (pageFilterQuery) {
        conditions.push(pageFilterQuery);
      }
    } else {
      conditions.push('isPageView = 0');
      const eventFilterQuery = buildEventFilterQuery(step.filter);
      if (eventFilterQuery) {
        conditions.push(eventFilterQuery);
      }
    }

    return conditions.join(' AND ');
  });
};

/**
 * Generates a windowFunnel subquery for funnel analysis within the selected [startDate, endDate) timeframe.
 */
export const buildWindowFunnelSubquery = (
  projectId: bigint,
  stepConditions: string[],
  startDate?: Date,
  endDate?: Date,
  conversionWindow: FunnelConversionWindow = DEFAULT_FUNNEL_CONVERSION_WINDOW,
  filterQueries?: string,
  fromClause: string = EVENT_FINAL_TABLE_NAME,
): string => {
  const windowSeconds = getFunnelConversionWindowSeconds(conversionWindow);

  // Push step predicates into WHERE before GROUP BY userId to discard non-matching events early.
  // All columns referenced by stepConditions are immutable across event_v2 revisions, so this is safe with FINAL.
  const stepPushdownClause =
    stepConditions.length > 0 ? `AND (${stepConditions.map((condition) => `(${condition})`).join(' OR ')})` : '';

  return `
    SELECT 
      userId,
      windowFunnel(${escape(windowSeconds)})(
        toDateTime(createdAt),
        ${stepConditions.map((condition) => `(${condition})`).join(',')}
      ) as maxStage
    FROM ${fromClause}
    WHERE projectId = ${escape(projectId)}
      ${startDate ? `AND createdAt >= '${formatClickhouseDate(startDate)}'` : ''}
      ${endDate ? `AND createdAt < '${formatClickhouseDate(endDate)}'` : ''}
      ${stepPushdownClause}
      ${filterQueries ?? ''}
    GROUP BY userId
  `;
};
