import { isEntityUnknown } from '@vemetric/common/event';
import { filterConfigSchema, type IEventFilter } from '@vemetric/common/filters';
import { normalizeFunnelConversionWindow, type FunnelStep } from '@vemetric/common/funnel';
import { userSortConfigSchema } from '@vemetric/common/sort';
import { queueUserDeletionJob } from '@vemetric/queues/clickhouse-deletion-queue';
import type { ClickhouseEvent } from 'clickhouse';
import { clickhouseEvent, clickhouseSession, clickhouseUser, getUserFilterQueries, isSessionOnline } from 'clickhouse';
import { dbClickhouseDeletion, dbFunnel, dbUserIdentificationMap, prismaClient } from 'database';
import { addDays, addMonths, startOfDay } from 'date-fns';
import { z } from 'zod';
import { logger } from '../utils/backend-logger';
import { getFilterFunnelsData } from '../utils/filter';
import { projectAdminProcedure, projectProcedure, projectTimespanProcedure, router } from '../utils/trpc';
import { vemetric } from '../utils/vemetric-client';

const EVENTS_PER_PAGE = 50;
const USERS_PER_PAGE = 50;
const RECENT_ACTIVITY_DAYS = 7;

const getFreePlanStartDate = (isSubscriptionActive: boolean) =>
  isSubscriptionActive ? undefined : addDays(startOfDay(new Date()), -30);

/**
 * Returns a map of userId -> (YYYY-MM-DD -> event count) for the last few days.
 * Errors are swallowed so the user list still loads without the activity.
 */
const getRecentActivity = async (props: { projectId: bigint; userIds: Array<bigint>; eventFilter?: IEventFilter }) => {
  const { projectId, userIds, eventFilter } = props;
  const activity: Record<string, Record<string, number>> = {};

  try {
    const rows = await clickhouseEvent.getEventCountsByDayForUsers({
      projectId,
      userIds,
      startDate: addDays(startOfDay(new Date()), -(RECENT_ACTIVITY_DAYS - 1)),
      eventFilter,
    });
    rows.forEach((row) => {
      activity[row.userId] ??= {};
      activity[row.userId][row.createdAt] = row.count;
    });
  } catch (err) {
    logger.error({ err, projectId: String(projectId) }, 'Failed to load recent user activity');
  }

  return activity;
};

export const usersRouter = router({
  list: projectTimespanProcedure
    .input(
      z.object({
        page: z.number().min(1).default(1),
        filterConfig: filterConfigSchema,
        sortConfig: userSortConfigSchema,
        search: z.string().optional(),
      }),
    )
    .query(async (opts) => {
      const {
        input: { page, filterConfig, sortConfig, search },
        ctx: { projectId, project, startDate, endDate },
      } = opts;

      const funnelsData = await getFilterFunnelsData(project.id, filterConfig);

      const { filterQueries } = getUserFilterQueries({ filterConfig, projectId, startDate, endDate, funnelsData });

      const offset = (page - 1) * USERS_PER_PAGE;
      const [users] = await Promise.all([
        clickhouseEvent.queryUsers({
          projectId,
          pagination: {
            type: 'offset',
            offset,
            limit: USERS_PER_PAGE + 1, // Get one extra to determine if there are more
          },
          filterQueries,
          filterConfig,
          sortConfig,
          startDate,
          endDate,
          search,
        }),
      ]);

      const hasNextPage = users.length > USERS_PER_PAGE;
      const paginatedUsers = hasNextPage ? users.slice(0, -1) : users;
      const [isInitialized, recentActivity] = await Promise.all([
        users.length > 0 || clickhouseEvent.getAllEventsCount(projectId).then((count) => count > 0),
        getRecentActivity({
          projectId,
          userIds: paginatedUsers.map((user) => user.id),
          // When sorting by a specific event, only count that event (same as the sort)
          eventFilter: sortConfig?.by?.type === 'event' && sortConfig.by.nameFilter ? sortConfig.by : undefined,
        }),
      ]);

      return {
        projectToken: project.token,
        users: paginatedUsers.map((user) => ({
          ...user,
          id: String(user.id),
          recentActivity: recentActivity[String(user.id)] ?? {},
        })),
        hasNextPage,
        isInitialized,
      };
    }),
  identifier: projectProcedure.input(z.object({ identifier: z.string() })).query(async (opts) => {
    const {
      input: { identifier },
      ctx: { projectId },
    } = opts;

    const user = await clickhouseUser.findByIdentifier(projectId, identifier);

    return { userId: user?.id };
  }),
  single: projectProcedure.input(z.object({ userId: z.string() })).query(async (opts) => {
    const {
      input,
      ctx: { projectId },
    } = opts;

    const userId = BigInt(input.userId);

    const [latestEvents, user, latestSession] = await Promise.all([
      clickhouseEvent.getLatestEventsByUserId({ projectId, userId, limit: 1 }),
      clickhouseUser.findById(projectId, userId, true),
      clickhouseSession.findLatestByUserId(projectId, userId),
    ]);

    const isOnline = isSessionOnline(latestSession);
    const latestEvent: (ClickhouseEvent & { isOnline: boolean }) | null = latestEvents[0]
      ? { ...latestEvents[0], isOnline }
      : null;

    const deviceData = {
      clientName: isEntityUnknown(latestEvent?.clientName)
        ? user?.device?.clientName || 'Unknown'
        : latestEvent?.clientName || 'Unknown',
      clientVersion: isEntityUnknown(latestEvent?.clientVersion)
        ? user?.device?.clientVersion || 'Unknown'
        : latestEvent?.clientVersion || 'Unknown',
      osName: isEntityUnknown(latestEvent?.osName)
        ? user?.device?.osName || 'Unknown'
        : latestEvent?.osName || 'Unknown',
      osVersion: isEntityUnknown(latestEvent?.osVersion)
        ? user?.device?.osVersion || 'Unknown'
        : latestEvent?.osVersion || 'Unknown',
      deviceType: isEntityUnknown(latestEvent?.deviceType)
        ? user?.device?.deviceType || 'unknown'
        : latestEvent?.deviceType || 'unknown',
    };

    return {
      isOnline,
      latestEvent,
      user: user
        ? { ...user, id: String(user.id), displayName: user.displayName || latestEvent?.userDisplayName }
        : null,
      deviceData,
    };
  }),
  delete: projectAdminProcedure.input(z.object({ userId: z.string().regex(/^\d+$/) })).mutation(async (opts) => {
    const {
      input: { userId },
      ctx: { projectId, project, user },
    } = opts;

    const deletion = await prismaClient.$transaction(async (tx) => {
      await dbUserIdentificationMap.deleteByUserIds(String(projectId), [userId], tx);
      return dbClickhouseDeletion.queueUsers(String(projectId), [userId], 'user-deleted', tx);
    });
    logger.info(
      { projectId: String(projectId), userId, deletion: deletion.id, by: user.id },
      'Tracked user queued for deletion',
    );

    try {
      await queueUserDeletionJob();
    } catch (err) {
      // Still queued in Postgres: the nightly run deletes it.
      logger.error({ err, deletion: deletion.id }, 'Failed to queue the user deletion job');
    }

    try {
      await vemetric.trackEvent('UserDeleted', {
        userIdentifier: user.id,
        userDisplayName: user.name,
        eventData: { projectId: project.id, projectDomain: project.domain, userId },
      });
    } catch (err) {
      logger.error({ err }, 'Track event error');
    }

    return { success: true };
  }),
  events: projectProcedure
    .input(
      z.object({
        userId: z.string(),
        cursor: z.string().optional(), // ISO timestamp string
        date: z.iso.date().optional(), // YYYY-MM-DD format
        filterConfig: filterConfigSchema,
      }),
    )
    .query(async (opts) => {
      const {
        input,
        ctx: { projectId, subscriptionStatus },
      } = opts;

      const userId = BigInt(input.userId);
      const limit = EVENTS_PER_PAGE + 1; // Get one extra to determine if there are more

      const startDate = getFreePlanStartDate(subscriptionStatus.isActive);

      // Get paginated events
      const events = await clickhouseEvent.getLatestEventsByUserId({
        projectId,
        userId,
        limit,
        cursor: input.cursor,
        startDate,
        date: input.date,
        filterConfig: input.filterConfig,
      });

      const hasMore = events.length > EVENTS_PER_PAGE;
      const latestEvents = hasMore ? events.slice(0, -1) : events;

      // Get sessions for these events
      const sessionIds = new Set(latestEvents.map((event) => event.sessionId));
      const sessions = sessionIds.size > 0 ? await clickhouseSession.findByIds(projectId, userId, sessionIds) : [];

      return {
        startDate,
        events: latestEvents,
        sessions: sessions.map((session) => ({
          ...session,
          isOnline: isSessionOnline(session),
        })),
        nextCursor: hasMore ? latestEvents[latestEvents.length - 1].createdAt : undefined,
        isNextEventSameSession: hasMore
          ? events[events.length - 1].sessionId === events[events.length - 2].sessionId
          : false,
      };
    }),
  activityHeatmap: projectProcedure.input(z.object({ userId: z.string() })).query(async (opts) => {
    const {
      input: { userId },
      ctx: { projectId, subscriptionStatus },
    } = opts;

    const startDate = getFreePlanStartDate(subscriptionStatus.isActive) ?? addMonths(new Date(), -6);

    // Get event counts for each day in the last 6 months
    const events = await clickhouseEvent.getEventCountsByDay({
      projectId,
      userId: BigInt(userId),
      startDate,
    });

    // Create a map of dates to event counts
    const eventMap = new Map<string, number>();
    events.forEach((event) => {
      eventMap.set(event.createdAt, event.count);
    });

    return { startDate, eventMap: Object.fromEntries(eventMap) };
  }),
  funnelProgress: projectProcedure
    .input(z.object({ projectId: z.string(), userId: z.string() }))
    .query(async (opts) => {
      const {
        input: { userId },
        ctx: { projectId, project, subscriptionStatus },
      } = opts;

      const startDate = getFreePlanStartDate(subscriptionStatus.isActive);

      // Get all funnels for the project
      const funnels = await dbFunnel.findByProjectId(project.id);

      if (funnels.length === 0) {
        return { funnelsData: [] };
      }

      // Get user's funnel progress
      const funnelProgress = await clickhouseEvent.getUserFunnelProgress(
        projectId,
        BigInt(userId),
        funnels.map((funnel) => ({
          id: funnel.id,
          name: funnel.name,
          steps: funnel.steps as FunnelStep[],
          conversionWindow: normalizeFunnelConversionWindow(funnel.conversionWindow),
        })),
        startDate,
      );

      // Prepare all funnels data with progress information
      const funnelsData = funnels.map((funnel) => {
        const progress = funnelProgress.find((p) => p.funnelId === funnel.id);
        return {
          funnelId: funnel.id,
          funnelName: funnel.name,
          funnelIcon: funnel.icon,
          completedStep: progress?.completedStep || 0,
          totalSteps: (funnel.steps as FunnelStep[]).length,
        };
      });

      return { funnelsData };
    }),
});
