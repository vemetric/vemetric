import type { TimeSpan } from '@vemetric/common/charts/timespans';
import type { IFilterConfig, IFunnelFilter } from '@vemetric/common/filters';
import { format, isSameDay, isSameYear } from 'date-fns';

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

  const mergedFilterConfig: IFilterConfig = {
    filters: alreadyHasStepFilter ? existingFilters : [...existingFilters, funnelStepFilter],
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

  if (isSameDay(fromDate, toDate)) {
    return isSameYear(fromDate, now) ? format(fromDate, 'MMM d') : format(fromDate, 'MMM d, yyyy');
  }

  if (isSameYear(fromDate, toDate)) {
    if (isSameYear(fromDate, now)) {
      return `${format(fromDate, 'MMM d')} – ${format(toDate, 'MMM d')}`;
    }
    return `${format(fromDate, 'MMM d')} – ${format(toDate, 'MMM d, yyyy')}`;
  }

  return `${format(fromDate, 'MMM d, yyyy')} – ${format(toDate, 'MMM d, yyyy')}`;
}
