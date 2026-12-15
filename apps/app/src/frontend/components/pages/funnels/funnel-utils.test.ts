import type { IFilterConfig } from '@vemetric/common/filters';
import { afterEach, describe, expect, it, vi } from 'vitest';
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

describe('formatFunnelCohortDateRange', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('formats UTC day boundaries in UTC regardless of local timezone offset', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-06-15T12:00:00.000Z'));

    expect(
      formatFunnelCohortDateRange({ from: '2026-01-01T00:00:00.000Z', to: '2026-01-31T23:59:59.000Z' }, 'custom'),
    ).toBe('Jan 1 – Jan 31');

    expect(
      formatFunnelCohortDateRange({ from: '2026-01-15T00:00:00.000Z', to: '2026-01-15T23:59:59.000Z' }, 'custom'),
    ).toBe('Jan 15');

    expect(
      formatFunnelCohortDateRange({ from: '2025-12-31T00:00:00.000Z', to: '2026-01-31T23:59:59.000Z' }, '3months'),
    ).toBe('Dec 31, 2025 – Jan 31, 2026');
  });

  it('includes year when a same-year range is not in the current UTC year', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-06-15T12:00:00.000Z'));

    expect(
      formatFunnelCohortDateRange({ from: '2025-01-01T00:00:00.000Z', to: '2025-01-31T23:59:59.000Z' }, 'custom'),
    ).toBe('Jan 1 – Jan 31, 2025');
  });

  it('includes time for short intraday timespans', () => {
    const label = formatFunnelCohortDateRange(
      { from: '2026-12-14T10:00:00.000Z', to: '2026-12-14T11:00:00.000Z' },
      '1hr',
    );
    expect(label).toMatch(/\d{2}:\d{2}/);
  });
});
