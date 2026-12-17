import type { IFilterConfig } from '@vemetric/common/filters';
import { describe, expect, it } from 'vitest';
import { buildFunnelStepUsersSearch } from './funnel-utils';

describe('buildFunnelStepUsersSearch', () => {
  it('preserves active timespan and merges existing filters with the funnel step filter', () => {
    const existingFilterConfig: IFilterConfig = {
      operator: 'and',
      filters: [{ type: 'location', countryFilter: { operator: 'oneOf', value: ['DE'] } }],
    };

    const search = buildFunnelStepUsersSearch({
      funnelId: 'funnel-1',
      stepIndex: 1,
      timespan: '3months',
      filterConfig: existingFilterConfig,
    });

    expect(search).toEqual({
      t: '3months',
      f: {
        operator: 'and',
        filters: [
          { type: 'location', countryFilter: { operator: 'oneOf', value: ['DE'] } },
          { type: 'funnel', id: 'funnel-1', step: 1, operator: 'completed' },
        ],
      },
    });
  });

  it('preserves custom start and end dates, avoids duplicating the same funnel step filter, and keeps existing operator', () => {
    const existingFilterConfig: IFilterConfig = {
      operator: 'or',
      filters: [{ type: 'funnel', id: 'funnel-1', step: 0, operator: 'completed' }],
    };

    const search = buildFunnelStepUsersSearch({
      funnelId: 'funnel-1',
      stepIndex: 0,
      timespan: 'custom',
      startDate: '2026-01-01',
      endDate: '2026-03-31',
      filterConfig: existingFilterConfig,
    });

    expect(search).toEqual({
      t: 'custom',
      sd: '2026-01-01',
      ed: '2026-03-31',
      f: {
        operator: 'or',
        filters: [{ type: 'funnel', id: 'funnel-1', step: 0, operator: 'completed' }],
      },
    });
  });
});
