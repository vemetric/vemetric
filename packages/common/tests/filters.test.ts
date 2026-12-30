import { describe, it, expect } from 'vitest';
import { filterConfigSchema, hasMultipleSubfiltersActive, type IFilter } from '../src/filters';

describe('hasMultipleSubfiltersActive', () => {
  it('should return false for a filter with no active subfilters', () => {
    const filter: IFilter = {
      type: 'page',
      originFilter: { operator: 'any', value: '' },
      pathFilter: { operator: 'any', value: '' },
    };
    expect(hasMultipleSubfiltersActive(filter)).toBe(false);
  });

  it('should return false for a filter with one active subfilter', () => {
    const filter: IFilter = {
      type: 'page',
      originFilter: { operator: 'contains', value: 'test' },
      pathFilter: { operator: 'any', value: '' },
    };
    expect(hasMultipleSubfiltersActive(filter)).toBe(false);
  });

  it('should return true for a filter with multiple active subfilters', () => {
    const filter: IFilter = {
      type: 'page',
      originFilter: { operator: 'contains', value: 'test' },
      pathFilter: { operator: 'startsWith', value: '/blog' },
    };
    expect(hasMultipleSubfiltersActive(filter)).toBe(true);
  });
});

describe('referrer type filter', () => {
  it('reads the old name direct as internal', () => {
    const parsed = filterConfigSchema.parse({
      operator: 'and',
      filters: [
        { type: 'referrerType', referrerTypeFilter: { operator: 'oneOf', value: ['direct', 'internal', 'none'] } },
      ],
    });
    expect(parsed?.filters[0]).toEqual({
      type: 'referrerType',
      referrerTypeFilter: { operator: 'oneOf', value: ['internal', 'none'] },
    });
  });
});

describe('firstVisit filter', () => {
  it('parses firstVisit filter fields and normalizes direct referrerType to internal', () => {
    const parsed = filterConfigSchema.parse({
      operator: 'and',
      filters: [
        {
          type: 'firstVisit',
          pathFilter: { operator: 'startsWith', value: '/blog' },
          referrerTypeFilter: { operator: 'oneOf', value: ['direct', 'search'] },
          utmSourceFilter: { operator: 'is', value: 'google' },
        },
      ],
    });

    expect(parsed?.filters[0]).toEqual({
      type: 'firstVisit',
      pathFilter: { operator: 'startsWith', value: '/blog' },
      referrerTypeFilter: { operator: 'oneOf', value: ['internal', 'search'] },
      utmSourceFilter: { operator: 'is', value: 'google' },
    });
  });

  it('detects multiple active subfilters on firstVisit filter', () => {
    expect(
      hasMultipleSubfiltersActive({
        type: 'firstVisit',
        pathFilter: { operator: 'startsWith', value: '/blog' },
        referrerFilter: { operator: 'any', value: '' },
      }),
    ).toBe(false);

    expect(
      hasMultipleSubfiltersActive({
        type: 'firstVisit',
        pathFilter: { operator: 'startsWith', value: '/blog' },
        referrerFilter: { operator: 'is', value: 'Google' },
      }),
    ).toBe(true);
  });
});
