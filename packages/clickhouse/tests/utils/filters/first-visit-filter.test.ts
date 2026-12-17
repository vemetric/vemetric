import { describe, expect, it } from 'vitest';
import { getUserFilterQueries } from '../../../src/utils/filters';
import { buildFirstVisitFilterQuery } from '../../../src/utils/filters/first-visit-filter';

describe('buildFirstVisitFilterQuery', () => {
  it('returns empty string when no subfilters are active', () => {
    expect(
      buildFirstVisitFilterQuery({
        type: 'firstVisit',
        pathFilter: { operator: 'any', value: '/blog' },
        referrerTypeFilter: { operator: 'oneOf', value: [] },
      }),
    ).toBe('');
  });

  it('builds argMax predicates for all supported first-visit fields and normalizes direct referrerType', () => {
    const query = buildFirstVisitFilterQuery({
      type: 'firstVisit',
      originFilter: { operator: 'is', value: 'https://example.com' },
      pathFilter: { operator: 'startsWith', value: '/blog' },
      referrerFilter: { operator: 'is', value: 'Google' },
      referrerUrlFilter: { operator: 'contains', value: 'google.com' },
      referrerTypeFilter: { operator: 'oneOf', value: ['direct', 'search'] },
      utmCampaignFilter: { operator: 'is', value: 'launch' },
      utmContentFilter: { operator: 'isNot', value: 'banner' },
      utmMediumFilter: { operator: 'is', value: 'organic' },
      utmSourceFilter: { operator: 'is', value: 'google' },
      utmTermFilter: { operator: 'endsWith', value: 'analytics' },
    });

    expect(query).toContain(`argMax(origin, updatedAt) = 'https://example.com'`);
    expect(query).toContain(`argMax(pathname, updatedAt) ILIKE '/blog%'`);
    expect(query).toContain(`argMax(referrer, updatedAt) = 'Google'`);
    expect(query).toContain(`argMax(referrerUrl, updatedAt) ILIKE '%google.com%'`);
    expect(query).toContain(`argMax(referrerType, updatedAt) IN ('internal','search')`);
    expect(query).toContain(`argMax(utmCampaign, updatedAt) = 'launch'`);
    expect(query).toContain(`argMax(utmContent, updatedAt) <> 'banner'`);
    expect(query).toContain(`argMax(utmMedium, updatedAt) = 'organic'`);
    expect(query).toContain(`argMax(utmSource, updatedAt) = 'google'`);
    expect(query).toContain(`argMax(utmTerm, updatedAt) ILIKE '%analytics'`);
  });
});

describe('getUserFilterQueries with firstVisit', () => {
  it('unions identified users from user table (no date filter) with anonymous users from session_v3 (within date range)', () => {
    const { filterQueries } = getUserFilterQueries({
      projectId: BigInt(42),
      startDate: new Date('2026-01-01T00:00:00.000Z'),
      endDate: new Date('2026-04-01T00:00:00.000Z'),
      filterConfig: {
        operator: 'and',
        filters: [
          {
            type: 'firstVisit',
            pathFilter: { operator: 'startsWith', value: '/blog' },
          },
        ],
      },
    });

    // Identified branch: all-time `user` table with argMax deduplication
    expect(filterQueries).toContain('FROM user');
    expect(filterQueries).toContain(`WHERE projectId='42'`);
    expect(filterQueries).toContain('GROUP BY id');
    expect(filterQueries).toContain('HAVING argMax(deleted, updatedAt) = 0');
    expect(filterQueries).toContain(`argMax(pathname, updatedAt) ILIKE '/blog%'`);

    // Anonymous branch: earliest non-deleted session in date range from `session_v3`
    expect(filterQueries).toContain('UNION DISTINCT');
    expect(filterQueries).toContain('FROM session_v3 FINAL');
    expect(filterQueries).toContain(`session_v3.startedAt >= '2026-01-01 00:00:00.000'`);
    expect(filterQueries).toContain(`session_v3.startedAt < '2026-04-01 00:00:00.000'`);
    expect(filterQueries).toContain(`(userIdentifier IS NULL OR userIdentifier = '')`);
    expect(filterQueries).toContain(`argMin(pathname, startedAt) ILIKE '/blog%'`);
  });

  it('combines firstVisit with other user filters via INTERSECT / UNION DISTINCT', () => {
    const andResult = getUserFilterQueries({
      projectId: BigInt(42),
      filterConfig: {
        operator: 'and',
        filters: [
          { type: 'firstVisit', referrerFilter: { operator: 'is', value: 'Google' } },
          { type: 'event', nameFilter: { operator: 'is', value: 'Signup' } },
        ],
      },
    });
    expect(andResult.filterQueries).toContain('INTERSECT');

    const orResult = getUserFilterQueries({
      projectId: BigInt(42),
      filterConfig: {
        operator: 'or',
        filters: [
          { type: 'firstVisit', referrerFilter: { operator: 'is', value: 'Google' } },
          { type: 'firstVisit', pathFilter: { operator: 'startsWith', value: '/blog' } },
        ],
      },
    });
    expect(orResult.filterQueries).toContain('UNION DISTINCT');
  });
});
