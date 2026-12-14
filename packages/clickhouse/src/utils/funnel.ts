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

export function resolveFunnelWindow(options: {
  conversionWindow?: FunnelConversionWindow | string | null;
  endDate?: Date;
  stepCount: number;
  now?: Date;
}): {
  conversionWindow: FunnelConversionWindow;
  windowSeconds: number;
  scanEndDate?: Date;
} {
  const { endDate, stepCount, now = new Date() } = options;
  const conversionWindow = normalizeFunnelConversionWindow(options.conversionWindow);
  const configuredSeconds = FUNNEL_CONVERSION_WINDOW_DATA[conversionWindow].seconds;
  const windowSeconds = configuredSeconds ?? UNLIMITED_FUNNEL_WINDOW_SECONDS;

  if (!endDate) {
    return { conversionWindow, windowSeconds, scanEndDate: undefined };
  }

  // Single-step funnels do not need lookahead beyond endDate.
  if (stepCount <= 1) {
    return { conversionWindow, windowSeconds, scanEndDate: endDate };
  }

  // Cap lookahead at now (preserving endDate if it is already >= now, e.g. end-of-day or test fixtures).
  const maxUpperBoundMs = Math.max(endDate.getTime(), now.getTime());
  if (configuredSeconds === null) {
    return {
      conversionWindow,
      windowSeconds,
      scanEndDate: new Date(maxUpperBoundMs),
    };
  }

  const lookaheadMs = endDate.getTime() + configuredSeconds * 1000;
  return {
    conversionWindow,
    windowSeconds,
    scanEndDate: new Date(Math.min(lookaheadMs, maxUpperBoundMs)),
  };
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
 * Generates a windowFunnel subquery for funnel analysis.
 * Step 1 is bounded to [startDate, endDate), while subsequent steps may complete within the conversion window
 * up to min(endDate + conversionWindow, now).
 */
export const buildWindowFunnelSubquery = (
  projectId: bigint,
  stepConditions: string[],
  startDate?: Date,
  endDate?: Date,
  conversionWindow: FunnelConversionWindow = DEFAULT_FUNNEL_CONVERSION_WINDOW,
  filterQueries?: string,
  fromClause: string = EVENT_FINAL_TABLE_NAME,
  now: Date = new Date(),
): string => {
  const { windowSeconds, scanEndDate } = resolveFunnelWindow({
    conversionWindow,
    endDate,
    stepCount: stepConditions.length,
    now,
  });

  const formattedEndDate = endDate ? formatClickhouseDate(endDate) : undefined;
  const effectiveStepConditions = stepConditions.map((condition, index) => {
    if (index === 0 && formattedEndDate) {
      return `(${condition}) AND createdAt < '${formattedEndDate}'`;
    }
    return condition;
  });

  // Push step predicates into WHERE before GROUP BY userId to discard non-matching events early.
  // All columns referenced by stepConditions are immutable across event_v2 revisions, so this is safe with FINAL.
  const stepPushdownClause =
    effectiveStepConditions.length > 0
      ? `AND (${effectiveStepConditions.map((condition) => `(${condition})`).join(' OR ')})`
      : '';

  return `
    SELECT 
      userId,
      windowFunnel(${escape(windowSeconds)})(
        toDateTime(createdAt),
        ${effectiveStepConditions.map((condition) => `(${condition})`).join(',')}
      ) as maxStage
    FROM ${fromClause}
    WHERE projectId = ${escape(projectId)}
      ${startDate ? `AND createdAt >= '${formatClickhouseDate(startDate)}'` : ''}
      ${scanEndDate ? `AND createdAt < '${formatClickhouseDate(scanEndDate)}'` : ''}
      ${stepPushdownClause}
      ${filterQueries ?? ''}
    GROUP BY userId
  `;
};
