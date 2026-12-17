import type { IFirstVisitFilter } from '@vemetric/common/filters';
import { normalizeReferrerType } from '@vemetric/common/sources';
import { buildListFilterQuery, buildStringFilterQuery } from './base-filters';

const defaultColumnExpr = (column: string) => `argMax(${column}, updatedAt)`;

export const buildFirstVisitFilterQuery = (
  filter: IFirstVisitFilter,
  columnExpr: (column: string) => string = defaultColumnExpr,
) => {
  const originQuery = buildStringFilterQuery(columnExpr('origin'), filter.originFilter);
  const pathQuery = buildStringFilterQuery(columnExpr('pathname'), filter.pathFilter);
  const referrerQuery = buildStringFilterQuery(columnExpr('referrer'), filter.referrerFilter);
  const referrerUrlQuery = buildStringFilterQuery(columnExpr('referrerUrl'), filter.referrerUrlFilter);
  const referrerTypeQuery = filter.referrerTypeFilter
    ? buildListFilterQuery(columnExpr('referrerType'), {
        ...filter.referrerTypeFilter,
        value: Array.from(new Set(filter.referrerTypeFilter.value.map(normalizeReferrerType))),
      })
    : '';
  const utmCampaignQuery = buildStringFilterQuery(columnExpr('utmCampaign'), filter.utmCampaignFilter);
  const utmContentQuery = buildStringFilterQuery(columnExpr('utmContent'), filter.utmContentFilter);
  const utmMediumQuery = buildStringFilterQuery(columnExpr('utmMedium'), filter.utmMediumFilter);
  const utmSourceQuery = buildStringFilterQuery(columnExpr('utmSource'), filter.utmSourceFilter);
  const utmTermQuery = buildStringFilterQuery(columnExpr('utmTerm'), filter.utmTermFilter);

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
