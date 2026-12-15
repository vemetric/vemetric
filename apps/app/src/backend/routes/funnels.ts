import { TRPCError } from '@trpc/server';
import { filterConfigSchema } from '@vemetric/common/filters';
import {
  DEFAULT_FUNNEL_CONVERSION_WINDOW,
  funnelConversionWindowSchema,
  funnelStepSchema,
  normalizeFunnelConversionWindow,
  type FunnelStep,
} from '@vemetric/common/funnel';
import { clickhouseEvent, getUserFilterQueries } from 'clickhouse';
import { dbFunnel } from 'database';
import { z } from 'zod';
import { logger } from '../utils/backend-logger';
import { getFilterFunnelsData } from '../utils/filter';
import { projectProcedure, projectTimespanProcedure, router } from '../utils/trpc';
import { vemetric } from '../utils/vemetric-client';

const upsertFunnelSchema = z.object({
  id: z.string().optional(),
  name: z.string().min(1, 'Funnel name is required'),
  steps: z.array(funnelStepSchema).min(1, 'At least one step is required'),
  icon: z.string().nullable(),
  conversionWindow: funnelConversionWindowSchema.optional(),
});

export const funnelsRouter = router({
  list: projectTimespanProcedure
    .input(
      z.object({
        filterConfig: filterConfigSchema,
      }),
    )
    .query(async (opts) => {
      const {
        input: { filterConfig },
        ctx: { project, projectId, startDate, endDate },
      } = opts;

      const funnels = await dbFunnel.findByProjectId(project.id);
      const funnelsData = await getFilterFunnelsData(project.id, filterConfig);
      const { filterQueries } = getUserFilterQueries({ filterConfig, projectId, startDate, endDate, funnelsData });
      const activeUsers = (await clickhouseEvent.getActiveUsers(projectId, { startDate, endDate, filterQueries })) ?? 0;

      const funnelsWithResults = await Promise.all(
        funnels.map(async (funnel) => {
          const steps = funnel.steps as FunnelStep[];
          const conversionWindow = normalizeFunnelConversionWindow(funnel.conversionWindow);

          const funnelResults = await clickhouseEvent.getFunnelResults(
            projectId,
            steps,
            startDate,
            endDate,
            conversionWindow,
            filterQueries,
          );

          const stepResults: Array<{ users: number }> = [{ users: activeUsers }];
          for (let i = 0; i < steps.length; i++) {
            const stageResult = funnelResults[i];
            stepResults.push({ users: stageResult?.userCount || 0 });
          }

          return {
            ...funnel,
            conversionWindow,
            steps,
            stepResults,
          };
        }),
      );

      return {
        activeUsers,
        funnels: funnelsWithResults,
      };
    }),

  get: projectProcedure.input(z.object({ id: z.string() })).query(async (opts) => {
    const {
      input: { id },
      ctx: { project },
    } = opts;

    const funnel = await dbFunnel.findById(id);

    if (!funnel || funnel.projectId !== project.id) {
      throw new TRPCError({ code: 'NOT_FOUND', message: 'Funnel not found' });
    }

    return {
      funnel: {
        ...funnel,
        conversionWindow: normalizeFunnelConversionWindow(funnel.conversionWindow),
      },
    };
  }),

  upsert: projectProcedure.input(upsertFunnelSchema).mutation(async (opts) => {
    const {
      input: { id, name, steps, icon, conversionWindow },
      ctx: { user, project },
    } = opts;

    if (id) {
      const existingFunnel = await dbFunnel.findById(id);
      if (!existingFunnel || existingFunnel.projectId !== project.id) {
        throw new TRPCError({ code: 'NOT_FOUND', message: 'Funnel not found' });
      }

      // Update existing funnel (only overwrite conversionWindow when explicitly provided)
      const funnel = await dbFunnel.update(id, {
        name,
        steps,
        icon,
        ...(conversionWindow !== undefined ? { conversionWindow } : {}),
      });

      try {
        await vemetric.trackEvent('FunnelUpdated', {
          userIdentifier: user.id,
          userDisplayName: user.name,
          eventData: {
            projectId: project.id,
            projectDomain: project.domain,
            funnelId: id,
            funnelName: name,
          },
        });
      } catch (err) {
        logger.error({ err }, 'Track event error');
      }

      return { id: funnel.id };
    } else {
      // Create new funnel
      const funnel = await dbFunnel.create({
        name,
        projectId: project.id,
        steps,
        icon,
        conversionWindow: conversionWindow ?? DEFAULT_FUNNEL_CONVERSION_WINDOW,
      });

      try {
        await vemetric.trackEvent('FunnelCreated', {
          userIdentifier: user.id,
          userDisplayName: user.name,
          eventData: {
            projectId: project.id,
            projectDomain: project.domain,
            funnelName: name,
          },
        });
      } catch (err) {
        logger.error({ err }, 'Track event error');
      }

      return { id: funnel.id };
    }
  }),

  delete: projectProcedure.input(z.object({ id: z.string() })).mutation(async (opts) => {
    const {
      input: { id },
      ctx: { user, project },
    } = opts;

    const funnel = await dbFunnel.findById(id);
    if (!funnel || funnel.projectId !== project.id) {
      throw new TRPCError({ code: 'NOT_FOUND', message: 'Funnel not found' });
    }

    await dbFunnel.delete(id);

    try {
      await vemetric.trackEvent('FunnelDeleted', {
        userIdentifier: user.id,
        userDisplayName: user.name,
        eventData: {
          projectId: project.id,
          projectDomain: project.domain,
          funnelId: id,
        },
      });
    } catch (err) {
      logger.error({ err }, 'Track event error');
    }

    return { success: true };
  }),

  getFunnelResults: projectTimespanProcedure
    .input(
      z.object({
        id: z.string(),
        filterConfig: filterConfigSchema,
        conversionWindow: funnelConversionWindowSchema.optional(),
      }),
    )
    .query(async (opts) => {
      const {
        input: { id, filterConfig, conversionWindow: conversionWindowOverride },
        ctx: { project, projectId, startDate, endDate },
      } = opts;

      const funnel = await dbFunnel.findById(id);
      if (!funnel || funnel.projectId !== project.id) {
        throw new TRPCError({ code: 'NOT_FOUND', message: 'Funnel not found' });
      }

      const effectiveConversionWindow =
        conversionWindowOverride ?? normalizeFunnelConversionWindow(funnel.conversionWindow);
      const funnelsData = await getFilterFunnelsData(project.id, filterConfig);
      const { filterQueries } = getUserFilterQueries({ filterConfig, projectId, startDate, endDate, funnelsData });

      const [funnelResults, activeUsers] = await Promise.all([
        clickhouseEvent.getFunnelResults(
          projectId,
          funnel.steps as FunnelStep[],
          startDate,
          endDate,
          effectiveConversionWindow,
          filterQueries,
        ),
        clickhouseEvent.getActiveUsers(projectId, { startDate, endDate, filterQueries }),
      ]);

      return {
        funnelResults,
        activeUsers,
        conversionWindow: effectiveConversionWindow,
        period: {
          from: startDate.toISOString(),
          to: (endDate ?? new Date()).toISOString(),
        },
      };
    }),
});
