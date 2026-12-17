import type { McpServer, ToolAnnotations } from '@modelcontextprotocol/server';
import { DEFAULT_FUNNEL_CONVERSION_WINDOW } from '@vemetric/common/funnel';
import { z } from 'zod';
import { listCallerProjects, type McpCaller } from './caller';
import { getConnectedAppsUrl } from './errors';
import { runCallerTool, runProjectTool } from './run-tool';
import { analyticsQueryRequestSchema } from '../api/schemas/analytics';
import { apiEventFilterSchema, apiFilterSchema } from '../api/schemas/api-filters';
import { eventPropertiesRequestSchema } from '../api/schemas/event-properties';
import { filterValuesRequestSchema } from '../api/schemas/filter-values';
import { funnelIdSchema, funnelResultsRequestSchema } from '../api/schemas/funnels';
import {
  userEventsRequestSchema,
  userSessionsRequestSchema,
  userSingleQuerySchema,
  usersListRequestSchema,
} from '../api/schemas/users';
import { queryAnalytics } from '../api/services/analytics';
import { listEventProperties } from '../api/services/event-properties';
import { getFilterValues } from '../api/services/filter-values';
import { getFunnelResults, listFunnels } from '../api/services/funnels';
import { getProject, listProjects } from '../api/services/project';
import { getUser, getUserEvents, getUserSessions, listUsers } from '../api/services/users';
import { formatApiDay } from '../api/utils/date';
import { FREE_PLAN_RETENTION_DAYS } from '../utils/retention';

// All three hints explicitly: ChatGPT's app directory requires them, Claude's needs readOnlyHint.
const annotations: ToolAnnotations = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };

const projectId = z
  .string()
  .optional()
  .describe('ID of the project (from list_projects). Can be omitted if you only have access to one project.');

const dateRange = analyticsQueryRequestSchema.shape.dateRange.describe(
  'Period in UTC. Either a preset ("live" = last 5 minutes, "1hr", "24hrs", "7days" and "30days" include today, "3months", "6months", "1year"), or [start, end] with YYYY-MM-DD dates (the end date includes the whole day) or UTC timestamps like 2026-01-31T12:00:00Z. get_project returns today\'s date.',
);

const filterShapes =
  'Fields with their own {"operator","value"}: page (origin, path, hash), event (name; properties list), location (country, city), utmTags (utmSource, utmMedium, utmCampaign, utmContent, utmTerm), firstVisit (origin, path, referrer, referrerUrl, referrerType, utmSource, utmMedium, utmCampaign, utmContent, utmTerm — all-time first visit for identified users, earliest session in period for anonymous users). "operator" and "value" directly on the filter: referrer, referrerUrl, referrerType, browser, device, os. user: {"anonymous":true|false}; funnel: {"id","step","operator":"completed"|"notCompleted"}.';

const filterMeaning =
  'Filters select users: the results include all data of the users who match in the period (a page filter for /blog also counts the other pages and sessions of those users). Only the pageviews and events metrics apply page and event filters to the counted pageviews and events themselves. Text operators: "eq", "notEq", "contains", "notContains", "startsWith", "endsWith"; list operators: "oneOf", "noneOf". "any" means no restriction and also matches users without a value, so for "has a value" use "notEq" with "" (list fields: "noneOf" with [""]). An empty string matches a missing value, e.g. {"type":"referrer","operator":"eq","value":""} for visits without a referrer or from the project\'s own domain (for no referrer only, use referrerType "none").';

const filters = analyticsQueryRequestSchema.shape.filters.describe(
  `Optional filters, each with a "type". Examples: {"type":"page","path":{"operator":"startsWith","value":"/blog"}}, {"type":"event","name":{"operator":"eq","value":"signup"},"properties":[{"property":"plan","operator":"eq","value":"pro"}]}, {"type":"location","country":{"operator":"oneOf","value":["US","DE"]}}, {"type":"referrer","operator":"eq","value":"Google"}, {"type":"utmTags","utmCampaign":{"operator":"eq","value":"newsletter"}}, {"type":"device","operator":"oneOf","value":["mobile"]}. ${filterMeaning} Look up exact values with list_filter_values first.`,
);

/**
 * The filter schema is ~5 KB of JSON Schema. Only query_analytics advertises it in full, the other tools describe
 * filters as objects with a `type` and validate them against the same schema, so tools/list stays small.
 * It's typed like the full filter list, so it can replace the filters of the REST request schemas.
 */
function createCompactFilters<S extends z.ZodType>(filterSchema: S, description: string) {
  const schema = z
    .array(z.looseObject({ type: z.string() }))
    .optional()
    .describe(description)
    .transform((value, ctx): z.output<S>[] | undefined => {
      if (value === undefined) {
        return undefined;
      }
      const result = z.array(filterSchema).safeParse(value);
      if (!result.success) {
        for (const issue of result.error.issues) {
          ctx.addIssue({ code: 'custom', message: issue.message, path: issue.path });
        }
        return z.NEVER;
      }
      return result.data;
    });
  return schema as unknown as z.ZodType<z.output<S>[] | undefined, z.input<S>[] | undefined>;
}

const compactFilters = createCompactFilters(
  apiFilterSchema,
  `Optional filters, with the same format and meaning as in query_analytics (they select users). Each one has a "type": ${filterShapes} Examples: {"type":"page","path":{"operator":"startsWith","value":"/blog"}}, {"type":"referrer","operator":"eq","value":"Google"}.`,
);

const filtersOperator = analyticsQueryRequestSchema.shape.filtersOperator.describe(
  'How to combine several filters: "and" (default) or "or".',
);

function limit(defaultLimit: number, what: string) {
  return z.number().int().min(1).max(1000).default(defaultLimit).describe(`Maximum number of ${what} to return.`);
}

const offset = z.number().int().min(0).default(0).describe('Number of items to skip, to get the next page.');

const userReference = {
  id: userSingleQuerySchema.shape.id.describe("Vemetric's internal user id (from list_users)."),
  identifier: userSingleQuerySchema.shape.identifier.describe(
    'The identifier the website or app sent to Vemetric for the user, usually its own user id (e.g. the primary key of the user in its database).',
  ),
};

function withHasMore(pagination: { limit: number; offset: number; returned: number }) {
  return { ...pagination, hasMore: pagination.returned === pagination.limit };
}

function withoutAvatar<T extends { avatarUrl?: unknown }>({ avatarUrl: _avatarUrl, ...user }: T) {
  return user;
}

export function registerTools(server: McpServer, caller: McpCaller) {
  server.registerTool(
    'list_projects',
    {
      title: 'List projects',
      description:
        "List the Vemetric projects (websites or apps) you can access, with id, name and domain. Call it first when the user has several projects or doesn't say which one they mean.",
      annotations,
    },
    () =>
      runCallerTool({ tool: 'list_projects', caller }, async () => {
        const result = listProjects(await listCallerProjects(caller));
        // Apps connected via OAuth only see what the user shared, so tell the model where more can be shared.
        return caller.kind === 'oauth'
          ? {
              ...result,
              sharing: `These are the projects the user shared with this app. They can share more in Vemetric under Account settings > Connected apps: ${getConnectedAppsUrl()}`,
            }
          : result;
      }),
  );

  server.registerTool(
    'get_project',
    {
      title: 'Get project',
      description:
        'Get a project\'s name, domain, creation date and first event, its Vemetric plan with the data it includes, and today\'s date in UTC to resolve relative dates like "last week".',
      inputSchema: z.object({ projectId }),
      annotations,
    },
    (input) =>
      runProjectTool({ tool: 'get_project', caller, input }, async (ctx) => {
        const { project } = getProject(ctx);
        const isPaid = ctx.subscriptionStatus.isActive;
        return {
          project: {
            id: project.id,
            name: project.name,
            domain: project.domain,
            createdAt: project.createdAt,
            firstEventAt: project.firstEventAt,
          },
          plan: {
            name: isPaid ? 'Professional' : 'Free',
            dataRetention: isPaid
              ? 'All data'
              : `Last ${FREE_PLAN_RETENTION_DAYS} days (the 3months, 6months and 1year presets are not available)`,
          },
          today: formatApiDay(new Date()),
        };
      }),
  );

  server.registerTool(
    'query_analytics',
    {
      title: 'Query analytics',
      description:
        'Query aggregated web and product analytics: users (unique visitors), pageviews, events (custom events), bounceRate (%) and visitDuration (seconds). Without groupBy it returns the totals of the period. Group by one dimension: "interval:auto" (or "interval:hour", "interval:day", "interval:week", "interval:month") for a time series, a field like "page:path", "referrer", "referrerType", "country", "deviceType", "utmCampaign" or "event:name", "event:prop:<name>" for a custom event property (find names with list_event_properties), or "firstVisit:<field>" for first-touch attribution. bounceRate and visitDuration are null where they don\'t apply to the grouping (e.g. per page or per event). referrerType values: none (no referrer: typed in, bookmarks, apps), search, social, llm, email, paid, internal (came from a page on the project\'s own domain; "direct" is accepted as an old name) and unknown (a website or source that isn\'t in Vemetric\'s list of known sources; visits without a referrer are none). Sort with orderBy, page with limit and offset (hasMore tells if there are more rows).',
      inputSchema: analyticsQueryRequestSchema.safeExtend({
        projectId,
        dateRange,
        metrics: analyticsQueryRequestSchema.shape.metrics.describe(
          'Metrics to return. Default: users, pageviews and events. bounceRate and visitDuration only when asked for.',
        ),
        groupBy: analyticsQueryRequestSchema.shape.groupBy.describe(
          'At most one dimension to group by, e.g. ["page:path"]. Empty for totals. "interval:auto" is hourly up to 2 days, daily up to 31 days, weekly up to 90 days and monthly beyond (presets: 24hrs hourly, 7days and 30days daily, 3months weekly, 6months and 1year monthly); for a fixed interval use "interval:hour", "interval:day", "interval:week" (weeks start on Monday) or "interval:month". Time series include intervals without data (counts 0, bounceRate/visitDuration null); if the period runs until now, the last interval is still in progress, so lower values there aren\'t a drop. Rows without a value (e.g. no referrer, or a visit from the project\'s own domain when grouping by referrer) are grouped under "", which also works as a filter value. "firstVisit:<field>" groups users by their first visit ever (first touch, can be before the period), e.g. with users + an event filter for conversions by first-touch source; anonymous users have none ("").',
        ),
        orderBy: analyticsQueryRequestSchema.shape.orderBy.describe(
          'At most one [field, direction] pair, e.g. [["pageviews","desc"]]. The field is a metric, the groupBy field or "date". Default: by date ascending for intervals, otherwise by the first metric that applies to the grouping, descending.',
        ),
        limit: limit(100, 'rows').describe(
          'Maximum number of rows to return. Default: 100, enough for any time series. Set a lower limit for top-N questions, e.g. 10.',
        ),
        offset,
        filters,
        filtersOperator,
      }),
      annotations,
    },
    (input) =>
      runProjectTool({ tool: 'query_analytics', caller, input }, async (ctx) => {
        const { period, pagination, data } = await queryAnalytics(ctx, input);
        return {
          period,
          pagination: { ...pagination, hasMore: input.groupBy.length > 0 && pagination.returned === pagination.limit },
          data,
        };
      }),
  );

  server.registerTool(
    'list_filter_values',
    {
      title: 'List filter values',
      description:
        'List the values that occur for fields in a period, e.g. event names, page paths, referrers, countries (ISO codes), UTM values or browsers. Use it to find exact values before filtering, or to answer which values exist. Values are sorted alphabetically, not by traffic: use query_analytics with groupBy for rankings. Empty values aren\'t listed; filter for them with "".',
      inputSchema: filterValuesRequestSchema.safeExtend({
        projectId,
        dateRange,
        fields: filterValuesRequestSchema.shape.fields.describe('Fields to list the values of, e.g. ["event:name"].'),
        limit: limit(50, 'values per field'),
        offset,
      }),
      annotations,
    },
    (input) =>
      runProjectTool({ tool: 'list_filter_values', caller, input }, async (ctx) => {
        const { period, data } = await getFilterValues(ctx, input);
        return {
          period,
          data: data.map(({ field, pagination, values }) => ({ field, values, pagination: withHasMore(pagination) })),
        };
      }),
  );

  server.registerTool(
    'list_event_properties',
    {
      title: 'List event properties',
      description:
        'List the property names of one or more custom events (e.g. "plan" of a "signup" event) with how many events and users have them. Use the names in query_analytics with groupBy "event:prop:<name>" plus an event filter to get the values, or in event filters. Find event names with list_filter_values (field "event:name"), then pass all events you are interested in at once.',
      inputSchema: eventPropertiesRequestSchema.safeExtend({
        projectId,
        eventNames: eventPropertiesRequestSchema.shape.eventNames.describe(
          'Exact names of the custom events (1 to 25), e.g. ["signup","purchase"].',
        ),
        dateRange,
        filters: compactFilters,
        filtersOperator,
        limit: limit(50, 'properties per event'),
        offset,
      }),
      annotations,
    },
    (input) =>
      runProjectTool({ tool: 'list_event_properties', caller, input }, async (ctx) => {
        const { period, data } = await listEventProperties(ctx, input);
        return {
          period,
          data: data.map(({ eventName, pagination, properties }) => ({
            eventName,
            properties,
            pagination: withHasMore(pagination),
          })),
        };
      }),
  );

  server.registerTool(
    'list_users',
    {
      title: 'List users',
      description:
        'List tracked users (identified and anonymous) active in the period, most recently seen first, with online status (isOnline). Search by name or identifier, filter (e.g. country, page), or sort (e.g. by last custom event).',
      inputSchema: usersListRequestSchema.safeExtend({
        projectId,
        dateRange,
        filters: compactFilters,
        filtersOperator,
        search: usersListRequestSchema.shape.search.describe(
          'Find users whose display name or identifier contains this text (case-insensitive), e.g. a name or email, instead of paging. They must be active in the period.',
        ),
        orderBy: usersListRequestSchema.shape.orderBy.describe(
          'Optional sorting, e.g. [["lastSeenAt","desc"]], or by when users last fired an event: [["lastEventFired","desc",{"name":{"operator":"eq","value":"signup"}}]].',
        ),
        limit: limit(20, 'users'),
        offset,
      }),
      annotations,
    },
    (input) =>
      runProjectTool({ tool: 'list_users', caller, input }, async (ctx) => {
        const { period, pagination, users } = await listUsers(ctx, input);
        return { period, pagination: withHasMore(pagination), users: users.map(withoutAvatar) };
      }),
  );

  server.registerTool(
    'get_user',
    {
      title: 'Get user',
      description:
        "Get one user by Vemetric's user id or the app's identifier for them: location, online status (isOnline), first/last seen, first visit (first-touch source, null if anonymous) and custom data.",
      inputSchema: userSingleQuerySchema.safeExtend({ projectId, ...userReference }),
      annotations,
    },
    (input) =>
      runProjectTool({ tool: 'get_user', caller, input }, async (ctx) => {
        const { user } = await getUser(ctx, input);
        return { user: withoutAvatar(user) };
      }),
  );

  server.registerTool(
    'get_user_sessions',
    {
      title: 'Get user sessions',
      description:
        "List one user's sessions, newest first: start/end times, duration, online status (isOnline), pageview/event counts, browser/OS/device, location, referrer, entry page and UTMs. Identify the user by id or identifier; pass a session id to get_user_events to inspect its events.",
      inputSchema: userSessionsRequestSchema
        .safeExtend({
          projectId,
          ...userReference,
          dateRange,
          limit: limit(20, 'sessions'),
          offset,
        })
        .superRefine((data, ctx) => {
          if ((data.id === undefined) === (data.identifier === undefined)) {
            ctx.addIssue({ code: 'custom', path: ['id'], message: 'Provide exactly one of id or identifier' });
          }
        }),
      annotations,
    },
    (input) =>
      runProjectTool({ tool: 'get_user_sessions', caller, input }, async (ctx) => {
        const { period, pagination, sessions } = await getUserSessions(ctx, input, input);
        return { period, pagination: withHasMore(pagination), sessions };
      }),
  );

  server.registerTool(
    'get_user_events',
    {
      title: 'Get user events',
      description:
        "List one user's events (pageviews and custom events), newest first, e.g. to see what someone did. Identify the user by id or identifier; optionally filter to one session with sessionId (from get_user_sessions).",
      inputSchema: userEventsRequestSchema
        .safeExtend({
          projectId,
          ...userReference,
          dateRange,
          sessionId: userEventsRequestSchema.shape.sessionId.describe('Filter to events of one session id.'),
          filters: createCompactFilters(
            apiEventFilterSchema,
            'Optional filters of type event, page, browser, device or os, in the same format as in query_analytics: page and event filters have one {"operator","value"} object per field (page: origin, path, hash; event: name), browser, device and os filters have "operator" and "value" directly. E.g. {"type":"event","name":{"operator":"eq","value":"signup"}}, {"type":"device","operator":"oneOf","value":["mobile"]}.',
          ),
          filtersOperator,
          limit: limit(50, 'events'),
          offset,
        })
        .superRefine((data, ctx) => {
          if ((data.id === undefined) === (data.identifier === undefined)) {
            ctx.addIssue({ code: 'custom', path: ['id'], message: 'Provide exactly one of id or identifier' });
          }
        }),
      annotations,
    },
    (input) =>
      runProjectTool({ tool: 'get_user_events', caller, input }, async (ctx) => {
        const { period, pagination, events } = await getUserEvents(ctx, input, input);
        return { period, pagination: withHasMore(pagination), events };
      }),
  );

  server.registerTool(
    'list_funnels',
    {
      title: 'List funnels',
      description: "List the project's funnels with their ids, names and steps.",
      inputSchema: z.object({ projectId }),
      annotations,
    },
    (input) => runProjectTool({ tool: 'list_funnels', caller, input }, (ctx) => listFunnels(ctx)),
  );

  server.registerTool(
    'get_funnel_results',
    {
      title: 'Get funnel results',
      description:
        'Get the results of a funnel in a period: users per step, step-to-step conversion and overall conversion (in %). Compare segments by calling it once per filter, e.g. with and without a referrer filter.',
      inputSchema: funnelResultsRequestSchema.safeExtend({
        projectId,
        funnelId: funnelIdSchema.describe('Funnel id (from list_funnels).'),
        dateRange,
        filters: compactFilters,
        filtersOperator,
      }),
      annotations,
    },
    (input) =>
      runProjectTool({ tool: 'get_funnel_results', caller, input }, async (ctx) => {
        const { period, funnel, results } = await getFunnelResults(ctx, input.funnelId, input);
        return {
          period,
          conversionWindow: input.conversionWindow ?? DEFAULT_FUNNEL_CONVERSION_WINDOW,
          funnel,
          results,
        };
      }),
  );
}
