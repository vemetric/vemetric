import type { IFilterConfig } from '@vemetric/common/filters';
import { describe, expect, it } from 'vitest';
import { buildFunnelStepUsersSearch, formatFunnelCohortDateRange } from './funnel-utils';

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

  it('preserves custom start and end dates and avoids duplicating the same funnel step filter', () => {
    const existingFilterConfig: IFilterConfig = {
      operator: 'and',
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
        operator: 'and',
        filters: [{ type: 'funnel', id: 'funnel-1', step: 0, operator: 'completed' }],
      },
    });
  });
});

describe('formatFunnelCohortDateRange', () => {
  it('formats multi-month ranges with years when spanning different years', () => {
    const label = formatFunnelCohortDateRange(
      { from: '2025-11-01T00:00:00.000Z', to: '2026-02-01T00:00:00.000Z' },
      '3months',
    );
    expect(label).toContain('2025');
    expect(label).toContain('2026');
  });

  it('includes time for short intraday timespans', () => {
    const label = formatFunnelCohortDateRange(
      { from: '2026-12-14T10:00:00.000Z', to: '2026-12-14T11:00:00.000Z' },
      '1hr',
    );
    expect(label).toMatch(/\d{2}:\d{2}/);
  });
});
