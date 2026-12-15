import type { TimeSpan } from '@vemetric/common/charts/timespans';
import type { IFilterConfig, IFunnelFilter } from '@vemetric/common/filters';
import { format, isSameDay } from 'date-fns';

const utcMonthDayFormatter = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  timeZone: 'UTC',
});

const utcMonthDayYearFormatter = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
  timeZone: 'UTC',
});

function isSameUtcDay(a: Date, b: Date): boolean {
  return (
    a.getUTCFullYear() === b.getUTCFullYear() &&
    a.getUTCMonth() === b.getUTCMonth() &&
    a.getUTCDate() === b.getUTCDate()
  );
}

function isSameUtcYear(a: Date, b: Date): boolean {
  return a.getUTCFullYear() === b.getUTCFullYear();
}

export function buildFunnelStepUsersSearch(options: {
  funnelId: string;
  stepIndex: number;
  timespan: TimeSpan;
  startDate?: string;
  endDate?: string;
  filterConfig?: IFilterConfig;
}) {
  const { funnelId, stepIndex, timespan, startDate, endDate, filterConfig } = options;

  const funnelStepFilter: IFunnelFilter = {
    type: 'funnel',
    id: funnelId,
    step: stepIndex,
    operator: 'completed',
  };

  const existingFilters = filterConfig?.filters ?? [];
  const alreadyHasStepFilter = existingFilters.some(
    (filter) =>
      filter.type === 'funnel' &&
      filter.id === funnelId &&
      filter.step === stepIndex &&
      filter.operator === 'completed',
  );

  const mergedFilterConfig: IFilterConfig = alreadyHasStepFilter
    ? {
        filters: existingFilters,
        operator: filterConfig?.operator ?? 'and',
      }
    : {
        filters: [...existingFilters, funnelStepFilter],
        operator: 'and',
      };

  return {
    t: timespan,
    ...(timespan === 'custom' && startDate ? { sd: startDate } : {}),
    ...(timespan === 'custom' && endDate ? { ed: endDate } : {}),
    f: mergedFilterConfig,
  };
}

export function formatFunnelCohortDateRange(period: { from: string; to: string }, timespan: TimeSpan): string {
  const fromDate = new Date(period.from);
  const toDate = new Date(period.to);
  if (Number.isNaN(fromDate.getTime()) || Number.isNaN(toDate.getTime())) {
    return '';
  }

  const now = new Date();
  const includeTime = timespan === 'live' || timespan === '1hr' || timespan === '24hrs';

  if (includeTime) {
    if (isSameDay(fromDate, toDate)) {
      return `${format(fromDate, 'MMM d, HH:mm')} – ${format(toDate, 'HH:mm')}`;
    }
    return `${format(fromDate, 'MMM d, HH:mm')} – ${format(toDate, 'MMM d, HH:mm')}`;
  }

  if (isSameUtcDay(fromDate, toDate)) {
    return isSameUtcYear(fromDate, now)
      ? utcMonthDayFormatter.format(fromDate)
      : utcMonthDayYearFormatter.format(fromDate);
  }

  if (isSameUtcYear(fromDate, toDate)) {
    if (isSameUtcYear(fromDate, now)) {
      return `${utcMonthDayFormatter.format(fromDate)} – ${utcMonthDayFormatter.format(toDate)}`;
    }
    return `${utcMonthDayFormatter.format(fromDate)} – ${utcMonthDayYearFormatter.format(toDate)}`;
  }

  return `${utcMonthDayYearFormatter.format(fromDate)} – ${utcMonthDayYearFormatter.format(toDate)}`;
}
