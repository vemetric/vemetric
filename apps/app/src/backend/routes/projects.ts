import { TRPCError } from '@trpc/server';
import { TIME_SPAN_DATA } from '@vemetric/common/charts/timespans';
import { MAX_EXCLUDED_COUNTRIES } from '@vemetric/common/countries';
import { getNormalizedDomain } from '@vemetric/common/url';
import { getDripSequence, getStepDelay } from '@vemetric/email/email-drip-sequences';
import { emailDripQueue } from '@vemetric/queues/email-drip-queue';
import { addToQueue } from '@vemetric/queues/queue-utils';
import { clickhouseClient, clickhouseEvent } from 'clickhouse';
import { dbProject, dbUserIdentificationMap, prismaClient, serializableTransaction } from 'database';
import { z } from 'zod';
import { logger } from '../utils/backend-logger';
import { sendProjectDeletionConfirmation } from '../utils/email';
import { projectDeletionRateLimiter } from '../utils/rate-limit';
import { fillTimeSeries, getTimeSpanStartDate } from '../utils/timeseries';
import {
  organizationAdminProcedure,
  organizationProcedure,
  projectOrPublicProcedure,
  projectProcedure,
  router,
} from '../utils/trpc';
import { vemetric } from '../utils/vemetric-client';

const projectNameInput = z.string().min(2);
const projectInput = z.object({ name: projectNameInput, domain: z.string() });

function normalizeProjectDomain(domain: string) {
  let resolvedDomain: string;
  try {
    let url = domain;
    if (!url.startsWith('http://') && !url.startsWith('https://')) {
      url = 'https://' + url;
    }

    resolvedDomain = getNormalizedDomain(url);
  } catch (err) {
    logger.error({ err, domain }, 'Domain resolution error');
    throw new TRPCError({ code: 'BAD_REQUEST', message: 'Invalid domain' });
  }

  const splittedDomain = resolvedDomain.split('.');
  if (splittedDomain.length < 2 || splittedDomain[0].length < 2 || splittedDomain[1].length < 2) {
    throw new TRPCError({ code: 'BAD_REQUEST', message: 'Invalid domain' });
  }

  return resolvedDomain;
}

export const projectsRouter = router({
  create: organizationAdminProcedure.input(projectInput).mutation(async (opts) => {
    const {
      input: { name, domain },
      ctx: { user, organization, subscriptionStatus },
    } = opts;

    // Ensure organization has completed pricing onboarding before creating projects
    if (!organization.pricingOnboarded) {
      throw new TRPCError({
        code: 'FORBIDDEN',
        message: 'Please complete pricing onboarding step before creating a project.',
      });
    }

    const resolvedDomain = normalizeProjectDomain(domain);

    try {
      const project = await serializableTransaction(async (client) => {
        // Check project limit for free plan
        if (!subscriptionStatus.isActive) {
          const existingProjects = await dbProject.findByOrganizationId({
            organizationId: organization.id,
            client,
          });
          if (existingProjects.length > 1) {
            throw new TRPCError({
              code: 'BAD_REQUEST',
              message: 'Please upgrade to a higher plan if you want to create more than 2 projects.',
            });
          }
        }

        // Check domain uniqueness
        const existingProject = await dbProject.findByDomain({ domain: resolvedDomain, client });
        if (existingProject) {
          throw new TRPCError({ code: 'BAD_REQUEST', message: 'There already exists a project with this domain' });
        }

        return dbProject.create({ name, domain: resolvedDomain, organizationId: organization.id, client });
      });

      try {
        await vemetric.trackEvent('ProjectCreated', {
          userIdentifier: user.id,
          userDisplayName: user.name,
          eventData: { projectId: project.id, domain: resolvedDomain },
          userData: { setOnce: { createdProject: true, projectDomain: resolvedDomain } },
        });
      } catch (err) {
        logger.error({ err, resolvedDomain, name }, 'Track event error');
      }

      try {
        const sequence = getDripSequence('NO_EVENTS');
        logger.info(
          { projectId: project.id, queueName: emailDripQueue.name, sequence },
          'Queuing project for email drip sequence',
        );
        await addToQueue(
          emailDripQueue,
          {
            projectId: project.id,
            sequenceType: sequence.type,
            stepNumber: 0,
          },
          {
            delay: getStepDelay(sequence.type, 0),
          },
        );
      } catch (err) {
        logger.error(
          {
            err,
            projectId: project.id,
            domain: resolvedDomain,
          },
          'Failed to queue project for email drip sequence',
        );
      }

      return { id: String(project.id) };
    } catch (err) {
      if (err instanceof TRPCError) {
        throw err;
      }

      throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR' });
    }
  }),

  settings: projectProcedure.query(async (opts) => {
    const {
      ctx: {
        project,
        var: { ipAddress },
      },
    } = opts;

    return {
      name: project.name,
      domain: project.domain,
      token: project.token,
      isActive: project.firstEventAt !== null,
      publicDashboard: project.publicDashboard,
      excludedIps: project.excludedIps ? project.excludedIps.split(',') : [],
      excludedCountries: project.excludedCountries ? project.excludedCountries.split(',') : [],
      currentIp: ipAddress,
    };
  }),

  edit: projectProcedure.input(z.object({ name: projectNameInput, domain: z.string() })).mutation(async (opts) => {
    const {
      input: { name, domain },
    } = opts;

    const projectId = String(opts.ctx.projectId);
    const resolvedDomain = normalizeProjectDomain(domain);
    await serializableTransaction(async (client) => {
      const currentProject = await dbProject.findById(projectId, client);
      if (!currentProject) {
        throw new TRPCError({ code: 'NOT_FOUND', message: 'Project not found' });
      }

      const updates: { name?: string; domain?: string } = {};

      if (name !== currentProject.name) {
        updates.name = name;
      }

      if (resolvedDomain !== currentProject.domain) {
        const existingProject = await dbProject.findByDomain({ domain: resolvedDomain, client });
        if (existingProject && existingProject.id !== currentProject.id) {
          throw new TRPCError({ code: 'BAD_REQUEST', message: 'There already exists a project with this domain' });
        }

        updates.domain = resolvedDomain;
      }

      if (Object.keys(updates).length > 0) {
        await dbProject.update(projectId, updates, client);
      }
    });

    return { id: projectId };
  }),

  togglePublic: projectProcedure.mutation(async (opts) => {
    const {
      ctx: { project },
    } = opts;

    await dbProject.update(project.id, { publicDashboard: !project.publicDashboard });
  }),

  overview: organizationProcedure.query(async (opts) => {
    const {
      ctx: { organizationId, user },
    } = opts;

    const timeSpan = '24hrs';
    const timeSpanData = TIME_SPAN_DATA[timeSpan];
    const startDate = getTimeSpanStartDate(timeSpan);

    const projects = await dbProject.findByOrganizationAndUserId(organizationId, user.id);
    const projectData = await Promise.all(
      projects.map(async (project) => {
        const projectId = BigInt(project.id);

        const dataPromises = Promise.all([
          clickhouseEvent.getCurrentActiveUsers(projectId),
          clickhouseEvent.getActiveUserTimeSeries(projectId, { timeSpan, startDate, filterQueries: '' }),
          clickhouseEvent.getActiveUsers(projectId, { startDate }),
        ]);

        return {
          project,
          dataPromises,
        };
      }),
    );

    return (
      await Promise.all(
        projectData.map(async ({ project, dataPromises }) => {
          const [currentActiveUsers, activeUsersTimeSeries, activeUsers] = await dataPromises;

          const activeUserTimeSeries = fillTimeSeries(activeUsersTimeSeries, startDate, timeSpanData.interval);

          return {
            id: String(project.id),
            name: project.name,
            domain: project.domain,
            currentActiveUsers,
            activeUserTimeSeries,
            activeUsers: activeUsers ?? 0,
          };
        }),
      )
    ).sort((a, b) => b.activeUsers - a.activeUsers);
  }),

  getEventIcons: projectOrPublicProcedure.query(async (opts) => {
    const {
      ctx: { project },
    } = opts;

    return project.eventIcons as Record<string, string>;
  }),

  setEventIcon: projectProcedure
    .input(z.object({ eventName: z.string(), emoji: z.string() }))
    .mutation(async (opts) => {
      const {
        input: { eventName, emoji },
        ctx: { project },
      } = opts;

      const currentIcons = (project.eventIcons as Record<string, string>) || {};
      const updatedIcons = { ...currentIcons, [eventName]: emoji };

      await dbProject.update(project.id, { eventIcons: updatedIcons });

      return updatedIcons;
    }),

  removeEventIcon: projectProcedure.input(z.object({ eventName: z.string() })).mutation(async (opts) => {
    const {
      input: { eventName },
      ctx: { project },
    } = opts;

    const currentIcons = (project.eventIcons as Record<string, string>) || {};
    const updatedIcons = { ...currentIcons };
    delete updatedIcons[eventName];

    await dbProject.update(project.id, { eventIcons: updatedIcons });

    return updatedIcons;
  }),

  addExcludedIp: projectProcedure.input(z.object({ ip: z.union([z.ipv4(), z.ipv6()]) })).mutation(async (opts) => {
    const {
      input: { ip },
      ctx: { project },
    } = opts;

    // Get current excluded IPs
    const currentIps = project.excludedIps ? project.excludedIps.split(',') : [];

    // Check if IP already exists
    if (currentIps.includes(ip)) {
      throw new TRPCError({
        code: 'BAD_REQUEST',
        message: 'This IP address is already excluded',
      });
    }

    // Add new IP and update
    currentIps.push(ip);
    const excludedIpsString = currentIps.join(',');
    await dbProject.update(project.id, { excludedIps: excludedIpsString });

    return { excludedIps: currentIps };
  }),

  removeExcludedIp: projectProcedure.input(z.object({ ip: z.string() })).mutation(async (opts) => {
    const {
      input: { ip },
      ctx: { project },
    } = opts;

    // Get current excluded IPs
    const currentIps = project.excludedIps ? project.excludedIps.split(',') : [];

    // Filter out the IP to remove
    const updatedIps = currentIps.filter((existingIp) => existingIp !== ip);

    // Update database
    const excludedIpsString = updatedIps.length > 0 ? updatedIps.join(',') : null;
    await dbProject.update(project.id, { excludedIps: excludedIpsString });

    return { excludedIps: updatedIps };
  }),

  addExcludedCountries: projectProcedure
    .input(
      z.object({
        countryCodes: z.array(
          z
            .string()
            .length(2)
            .regex(/^[A-Z]{2}$/),
        ),
      }),
    )
    .mutation(async (opts) => {
      const {
        input: { countryCodes },
        ctx: { project },
      } = opts;

      const currentCountries = project.excludedCountries ? project.excludedCountries.split(',') : [];
      const newCountries = Array.from(new Set([...currentCountries, ...countryCodes]));

      if (newCountries.length > MAX_EXCLUDED_COUNTRIES) {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: `Maximum ${MAX_EXCLUDED_COUNTRIES} countries can be excluded`,
        });
      }

      const excludedCountriesString = newCountries.join(',');
      await dbProject.update(project.id, { excludedCountries: excludedCountriesString });

      return { excludedCountries: newCountries };
    }),

  removeExcludedCountry: projectProcedure.input(z.object({ countryCode: z.string() })).mutation(async (opts) => {
    const {
      input: { countryCode },
      ctx: { project },
    } = opts;

    const currentCountries = project.excludedCountries ? project.excludedCountries.split(',') : [];
    const updatedCountries = currentCountries.filter((existing: string) => existing !== countryCode);
    const excludedCountriesString = updatedCountries.length > 0 ? updatedCountries.join(',') : null;

    await dbProject.update(project.id, { excludedCountries: excludedCountriesString });

    return { excludedCountries: updatedCountries };
  }),

  requestDeletion: organizationAdminProcedure
    .input(z.object({ projectId: z.string(), confirmDomain: z.string() }))
    .mutation(async (opts) => {
      const {
        input: { projectId, confirmDomain },
        ctx: { user, organization },
      } = opts;

      const project = await dbProject.findById(projectId);
      if (!project) {
        throw new TRPCError({ code: 'NOT_FOUND', message: 'Project not found' });
      }

      // Verify project belongs to this organization
      if (project.organizationId !== organization.id) {
        throw new TRPCError({ code: 'FORBIDDEN', message: 'Project does not belong to this organization' });
      }

      // Verify the confirmation domain matches
      if (confirmDomain !== project.domain) {
        throw new TRPCError({ code: 'BAD_REQUEST', message: 'Project domain does not match' });
      }

      // Rate limit: one email per project per 5 minutes
      const rateLimitKey = `${projectId}:${user.id}`;
      if (!projectDeletionRateLimiter.tryAcquire(rateLimitKey)) {
        throw new TRPCError({
          code: 'TOO_MANY_REQUESTS',
          message: 'Please wait a few minutes before requesting another deletion email',
        });
      }

      try {
        await sendProjectDeletionConfirmation(user.email, user.name, projectId, project.name, project.domain, user.id);

        logger.info({ projectId, userId: user.id, domain: project.domain }, 'Project deletion email sent');

        return { success: true };
      } catch (err) {
        projectDeletionRateLimiter.reset(rateLimitKey);
        logger.error({ err, projectId }, 'Failed to send project deletion email');
        throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: 'Failed to send confirmation email' });
      }
    }),

  resetProjectData: organizationAdminProcedure.input(z.object({ projectId: z.string() })).mutation(async (opts) => {
    const {
      input: { projectId },
      ctx: { organization },
    } = opts;

    const project = await dbProject.findById(projectId);
    if (!project) {
      throw new TRPCError({ code: 'NOT_FOUND', message: 'Project not found' });
    }

    // Verify project belongs to this organization
    if (project.organizationId !== organization.id) {
      throw new TRPCError({ code: 'FORBIDDEN', message: 'Project does not belong to this organization' });
    }

    // Delete all analytics data from ClickHouse
    const tables = ['event', 'session', 'session_v2', 'device', 'user'];
    await Promise.all([
      ...tables.map((table) =>
        clickhouseClient.command({
          query: `ALTER TABLE ${table} DELETE WHERE projectId = {projectId:UInt64} SETTINGS mutations_sync = 2`,
          query_params: { projectId },
        }),
      ),
    ]).catch((err) => {
      logger.error({ err, projectId }, 'Failed to delete project data from ClickHouse');
      throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: 'Failed to reset project data' });
    });

    await Promise.all([
      dbUserIdentificationMap.deleteByProjectId(projectId),
      prismaClient.project.update({
        where: { id: projectId },
        data: { firstEventAt: null },
      }),
    ]).catch((err) => {
      logger.error({ err, projectId }, 'Failed to reset project data in database');
      throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: 'Failed to reset project data' });
    });

    return { success: true };
  }), 
});
