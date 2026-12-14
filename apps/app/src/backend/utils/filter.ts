import type { IFilterConfig } from '@vemetric/common/filters';
import { normalizeFunnelConversionWindow, type FunnelStep } from '@vemetric/common/funnel';
import type { FunnelFilterDefinition } from 'clickhouse';
import { dbFunnel } from 'database';

export const getFilterFunnelsData = async (projectId: string, filterConfig: IFilterConfig) => {
  const funnelsData = new Map<string, FunnelFilterDefinition>();
  const hasFunnelFilterActive = filterConfig && filterConfig.filters.some((filter) => filter.type === 'funnel');
  if (hasFunnelFilterActive) {
    const funnels = await dbFunnel.findByProjectId(projectId);

    funnels.forEach((funnel) => {
      if (funnel && funnel.projectId === projectId) {
        funnelsData.set(funnel.id, {
          steps: funnel.steps as FunnelStep[],
          conversionWindow: normalizeFunnelConversionWindow(funnel.conversionWindow),
        });
      }
    });
  }

  return funnelsData;
};
