import { formatClickhouseDate } from '@vemetric/common/date';
import type { IUserSortConfig } from '@vemetric/common/sort';
import { escape } from 'sqlstring';
import { EVENT_FINAL_TABLE_NAME } from '../../consts';
import { buildEventFilterQueries } from '../filters/event-filter';

export const buildUserSortQueries = (
  sortConfig: IUserSortConfig,
  projectId: bigint,
  startDate?: Date,
  endDate?: Date,
) => {
  const sortBy = sortConfig?.by;
  if (sortBy && typeof sortBy === 'object' && sortBy.type === 'event' && sortBy.nameFilter) {
    const eventFilterQueries = buildEventFilterQueries({
      operator: 'and',
      filters: [sortBy],
    });
    const direction = sortConfig.direction === 'asc' ? 'ASC' : 'DESC';

    return {
      joinClause: `LEFT JOIN (
        SELECT userId, maxOrNull(createdAt) as lastEventFiredAt
        FROM ${EVENT_FINAL_TABLE_NAME}
        WHERE projectId=${escape(projectId)}
          ${startDate ? `AND createdAt >= '${formatClickhouseDate(startDate)}'` : ''}
          ${endDate ? `AND createdAt < '${formatClickhouseDate(endDate)}'` : ''}
          ${eventFilterQueries ? `AND (${eventFilterQueries})` : ''}
          AND isPageView <> 1
        GROUP BY userId
      ) e ON e.userId = u.userId`,
      sortSelect: ', e.lastEventFiredAt as lastEventFiredAt',
      orderByClause: `ORDER BY e.lastEventFiredAt ${direction} NULLS LAST, u.userId ASC`,
      isSortByEvent: true,
    };
  }

  const field = sortConfig?.by.type === 'field' ? sortConfig.by.fieldName : 'lastSeenAt';
  const direction = sortConfig?.direction === 'asc' ? 'ASC' : 'DESC';
  const orderColumn = field === 'lastSeenAt' ? 'maxCreatedAt' : `u.${field}`;

  return {
    joinClause: '',
    sortSelect: '',
    orderByClause: `ORDER BY ${orderColumn} ${direction}, u.userId ASC`,
    isSortByEvent: false,
  };
};
