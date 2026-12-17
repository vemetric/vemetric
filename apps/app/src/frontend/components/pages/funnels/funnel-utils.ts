import type { TimeSpan } from '@vemetric/common/charts/timespans';
import type { IFilterConfig, IFunnelFilter } from '@vemetric/common/filters';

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
