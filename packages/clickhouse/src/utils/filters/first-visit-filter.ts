import type { IFirstVisitFilter } from '@vemetric/common/filters';
import { normalizeReferrerType } from '@vemetric/common/sources';
import { buildListFilterQuery, buildStringFilterQuery } from './base-filters';

const argMaxCol = (column: string) => `argMax(${column}, updatedAt)`;

export const buildFirstVisitFilterQuery = (filter: IFirstVisitFilter) => {
  const originQuery = buildStringFilterQuery(argMaxCol('origin'), filter.originFilter);
  const pathQuery = buildStringFilterQuery(argMaxCol('pathname'), filter.pathFilter);
  const referrerQuery = buildStringFilterQuery(argMaxCol('referrer'), filter.referrerFilter);
  const referrerUrlQuery = buildStringFilterQuery(argMaxCol('referrerUrl'), filter.referrerUrlFilter);
  const referrerTypeQuery = filter.referrerTypeFilter
    ? buildListFilterQuery(argMaxCol('referrerType'), {
        ...filter.referrerTypeFilter,
        value: Array.from(new Set(filter.referrerTypeFilter.value.map(normalizeReferrerType))),
      })
    : '';
  const utmCampaignQuery = buildStringFilterQuery(argMaxCol('utmCampaign'), filter.utmCampaignFilter);
  const utmContentQuery = buildStringFilterQuery(argMaxCol('utmContent'), filter.utmContentFilter);
  const utmMediumQuery = buildStringFilterQuery(argMaxCol('utmMedium'), filter.utmMediumFilter);
  const utmSourceQuery = buildStringFilterQuery(argMaxCol('utmSource'), filter.utmSourceFilter);
  const utmTermQuery = buildStringFilterQuery(argMaxCol('utmTerm'), filter.utmTermFilter);

  const query = [
    originQuery,
    pathQuery,
    referrerQuery,
    referrerUrlQuery,
    referrerTypeQuery,
    utmCampaignQuery,
    utmContentQuery,
    utmMediumQuery,
    utmSourceQuery,
    utmTermQuery,
  ]
    .map((s) => s.trim())
    .filter(Boolean)
    .join(' AND ');

  return query ? `(${query})` : '';
};
