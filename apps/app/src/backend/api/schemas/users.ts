import { z } from '@hono/zod-openapi';
import { sortDirectionSchema } from '@vemetric/common/sort';
import { apiFilterSchema, apiEventFilterSchema, apiFiltersOperatorSchema, eventApiFilterSchema } from './api-filters';
import { apiDateRangeSchema, apiTimestampSchema, checkDateRangeOrder } from './common';
import { apiEventItemSchema } from './event';

const usersOrderByFieldSchema = z.enum(['lastSeenAt', 'displayName', 'identifier', 'country']).openapi({
  description: 'Sortable user field.',
  example: 'lastSeenAt',
});

const usersEventOrderByFieldSchema = z.literal('lastEventFired').openapi({
  description: 'Special sort field that sorts users by when they last fired a matching event filter.',
  example: 'lastEventFired',
});

const usersEventOrderByFilterSchema = eventApiFilterSchema.omit({ type: true }).openapi({
  description: 'Event filter used to determine when a user last fired a matching event.',
});

const usersOrderByItemSchema = z.union(
  [
    z.tuple([usersOrderByFieldSchema, sortDirectionSchema]),
    z.tuple([usersEventOrderByFieldSchema, sortDirectionSchema, usersEventOrderByFilterSchema]),
  ],
  { error: 'orderBy item must be [field, direction] or ["lastEventFired", direction, eventFilter]' },
);

const usersOrderBySchema = z
  .array(usersOrderByItemSchema)
  .max(1, 'orderBy can include max one item')
  .openapi({
    description:
      "Gives you the ability to order users by a specific field and direction. At the moment it's only possible to order by one field.",
    default: [['lastSeenAt', 'desc']],
    'x-vemetric-docs': {
      hideTupleVariantChildren: true,
    },
    example: [
      [
        'lastEventFired',
        'desc',
        {
          name: { operator: 'eq', value: 'Signup' },
          properties: [{ property: 'provider', operator: 'eq', value: 'google' }],
        },
      ],
    ],
  });

const nullableFirstVisitString = (description: string, example: string) =>
  z.string().nullable().openapi({ description, example });

const userFirstVisitSchema = z
  .object({
    referrer: nullableFirstVisitString('Referrer of the first visit, `null` without one.', 'Google'),
    referrerUrl: nullableFirstVisitString('Referrer URL of the first visit.', 'https://www.google.com/'),
    referrerType: nullableFirstVisitString(
      'Referrer type of the first visit, with the same values as the `referrerType` filter.',
      'search',
    ),
    origin: nullableFirstVisitString('Origin of the page the user entered on.', 'https://example.com'),
    path: nullableFirstVisitString('Path of the page the user entered on.', '/pricing'),
    utmSource: nullableFirstVisitString('UTM source of the first visit.', 'newsletter'),
    utmMedium: nullableFirstVisitString('UTM medium of the first visit.', 'email'),
    utmCampaign: nullableFirstVisitString('UTM campaign of the first visit.', 'spring_launch'),
    utmContent: nullableFirstVisitString('UTM content of the first visit.', 'hero_cta'),
    utmTerm: nullableFirstVisitString('UTM term of the first visit.', 'web analytics'),
  })
  .openapi({
    description:
      "The user's first visit ever (first-touch attribution): where they came from and which page they entered on. It can be before the selected period. `null` for anonymous users (Vemetric stores the first visit when a user is identified) and for users without a pageview.",
  });

export const userListItemSchema = z
  .object({
    id: z.string().openapi({
      description: "Vemetric's internal user ID.",
      example: '123',
    }),
    identifier: z.string().nullable().openapi({
      description: 'User identifier if available (the value you provided to identify the user).',
      example: 'john@example.com',
    }),
    displayName: z.string().nullable().openapi({
      description: 'User display name if available.',
      example: 'John Doe',
    }),
    country: z.string().nullable().openapi({
      description: 'ISO-3166 alpha-2 country code, or `null` when unknown.',
      example: 'US',
    }),
    city: z.string().nullable().openapi({
      description: 'User city, or `null` when unknown.',
      example: 'Berlin',
    }),
    lastSeenAt: apiTimestampSchema.nullable().openapi({
      description: 'UTC timestamp of the latest event or session activity for this user within the selected period.',
    }),
    isOnline: z.boolean().openapi({
      description: 'Whether the user is currently online based on recent session activity.',
      example: true,
    }),
    firstSeenAt: apiTimestampSchema.nullable().openapi({
      description:
        'UTC timestamp of when the user was first seen, also before the selected period. `null` for anonymous users.',
    }),
    firstVisit: userFirstVisitSchema.nullable(),
    lastEventFiredAt: apiTimestampSchema.nullable().openapi({
      description:
        'UTC timestamp of when the user last fired the event referenced by `orderBy[0][2]`. Populated only for `orderBy[0][0] = "lastEventFired"`, otherwise `null`.',
    }),
    avatarUrl: z.string().nullable().openapi({
      description: 'Avatar URL if available.',
      example: 'https://cdn.example.com/avatar.png',
    }),
    data: z.record(z.string(), z.any()).openapi({
      description: 'Data attributes collected for this user.',
      example: { plan: 'pro', company: 'Vemetric' },
    }),
    anonymous: z.boolean().openapi({
      description: 'Whether the user is anonymous (not identified).',
      example: false,
    }),
  })
  .openapi({
    description: 'Compact summary user row.',
  });

export const userSingleQuerySchema = z
  .object({
    id: z.string().regex(/^\d+$/, 'id must be a numeric user id').optional().openapi({
      description: "Vemetric's internal user ID. You have to either provide `id` or `identifier`.",
      example: '123',
    }),
    identifier: z.string().min(1).optional().openapi({
      description: 'User identifier value. You have to either provide `identifier` or `id`.',
      example: 'your-user-id',
    }),
  })
  .superRefine((data, ctx) => {
    const hasId = typeof data.id === 'string';
    const hasIdentifier = typeof data.identifier === 'string';

    if (hasId === hasIdentifier) {
      ctx.addIssue({
        code: 'custom',
        path: ['id'],
        message: 'Provide exactly one of id or identifier',
      });
      ctx.addIssue({
        code: 'custom',
        path: ['identifier'],
        message: 'Provide exactly one of id or identifier',
      });
    }
  })
  .openapi({
    description: 'Query parameters for fetching one user. Exactly one of `id` or `identifier` is required.',
  });

export const usersListRequestSchema = z
  .object({
    dateRange: apiDateRangeSchema,
    filters: z
      .array(apiFilterSchema)
      .optional()
      .openapi({
        description: 'Optional filters to restrict the user list.',
        'x-vemetric-docs': { collapseByDefault: true },
      }),
    filtersOperator: apiFiltersOperatorSchema.default('and').openapi({
      description: 'Operator to apply between multiple filters.',
    }),
    search: z
      .string()
      .trim()
      .min(1, 'search must not be empty')
      .max(200, 'search can be at most 200 characters')
      .optional()
      .openapi({
        description:
          'Only users whose display name or identifier contains this text (case-insensitive), e.g. a name or an email address.',
        example: 'john',
      }),
    orderBy: usersOrderBySchema.optional(),
    limit: z
      .number()
      .int()
      .min(1)
      .max(1000)
      .default(100)
      .openapi({ description: 'Limits the number of returned users. Max value is 1000.' }),
    offset: z
      .number()
      .int()
      .min(0)
      .default(0)
      .openapi({ description: 'Number of users to skip from the start of the result set.' }),
  })
  .superRefine((data, ctx) => {
    checkDateRangeOrder(data.dateRange, ctx);
  })
  .openapi({
    description: 'Request payload for querying a paginated list of users.',
  });

export type UsersListRequest = z.infer<typeof usersListRequestSchema>;

export const usersListResponseSchema = z
  .object({
    period: z
      .object({
        from: apiTimestampSchema.openapi({
          description: 'Resolved UTC start timestamp for the user list query window.',
        }),
        to: apiTimestampSchema.openapi({
          description: 'Resolved UTC end timestamp for the user list query window.',
        }),
      })
      .openapi({
        description: 'Resolved query period.',
      }),
    pagination: z
      .object({
        limit: z.number().int().min(1).openapi({
          description: 'Applied row limit.',
        }),
        offset: z.number().int().min(0).openapi({
          description: 'Applied row offset.',
        }),
        returned: z.number().int().min(0).openapi({
          description: 'Number of user rows returned in `users`.',
        }),
      })
      .openapi({
        description: 'Pagination metadata.',
      }),
    users: z.array(userListItemSchema).openapi({
      description: 'List of user rows for the current page.',
    }),
  })
  .openapi({
    description: 'Successful users list response payload.',
  });

export const usersSingleResponseSchema = z
  .object({
    user: userListItemSchema
      .omit({
        lastEventFiredAt: true,
      })
      .openapi({
        description: 'Resolved user row.',
      }),
  })
  .openapi({
    description: 'Successful single user response payload.',
  });

export const userEventsRequestSchema = z
  .object({
    dateRange: apiDateRangeSchema,
    sessionId: z
      .string()
      .trim()
      .min(1, 'sessionId must not be empty')
      .max(200, 'sessionId can be at most 200 characters')
      .optional()
      .openapi({
        description: 'Optional session ID to return only events belonging to that session.',
        example: 'sess_123',
      }),
    filters: z
      .array(apiEventFilterSchema)
      .optional()
      .openapi({
        description: 'Optional filters to restrict returned events.',
        'x-vemetric-docs': { collapseByDefault: true },
      }),
    filtersOperator: apiFiltersOperatorSchema.default('and').openapi({
      description: 'Operator to apply between multiple filters.',
    }),
    limit: z
      .number()
      .int()
      .min(1)
      .max(1000)
      .default(100)
      .openapi({ description: 'Limits the number of returned events. Max value is 1000.' }),
    offset: z
      .number()
      .int()
      .min(0)
      .default(0)
      .openapi({ description: 'Number of events to skip from the start of the result set.' }),
  })
  .superRefine((data, ctx) => {
    checkDateRangeOrder(data.dateRange, ctx);
  })
  .openapi({
    description: 'Request payload for querying one user’s events.',
  });

export const apiUserSessionSchema = z
  .object({
    id: z.string().openapi({
      description: 'Session ID.',
      example: 'sess_123',
    }),
    startedAt: apiTimestampSchema.openapi({
      description: 'UTC timestamp when the session started.',
    }),
    endedAt: apiTimestampSchema.openapi({
      description: 'UTC timestamp of the latest recorded activity in the session.',
    }),
    duration: z.number().openapi({
      description: 'Session duration in seconds.',
      example: 120,
    }),
    isOnline: z.boolean().openapi({
      description: 'Whether the session is currently active.',
      example: false,
    }),
    pageviews: z.number().int().min(0).openapi({
      description: 'Number of pageview events in the session.',
      example: 3,
    }),
    events: z.number().int().min(0).openapi({
      description: 'Number of custom (non-pageview) events in the session.',
      example: 2,
    }),
    browser: z.string().nullable().openapi({
      description: 'Browser name detected for the session, or `null` when unknown.',
      example: 'Chrome',
    }),
    os: z.string().nullable().openapi({
      description: 'Operating system detected for the session, or `null` when unknown.',
      example: 'macOS',
    }),
    deviceType: z.string().nullable().openapi({
      description: 'Device type detected for the session, or `null` when unknown.',
      example: 'desktop',
    }),
    country: z.string().nullable().openapi({
      description: 'ISO-3166 alpha-2 country code, or `null` when unknown.',
      example: 'US',
    }),
    city: z.string().nullable().openapi({
      description: 'City name, or `null` when unknown.',
      example: 'San Francisco',
    }),
    referrer: z.string().nullable().openapi({
      description: 'Referrer name, or `null` without one.',
      example: 'Google',
    }),
    referrerUrl: z.string().nullable().openapi({
      description: 'Referrer URL, or `null` without one.',
      example: 'https://google.com',
    }),
    referrerType: z.string().nullable().openapi({
      description: 'Referrer category/type, with the same values as the `referrerType` filter.',
      example: 'search',
    }),
    origin: z.string().nullable().openapi({
      description: 'Entry page URL origin, or `null` when unavailable.',
      example: 'https://example.com',
    }),
    path: z.string().nullable().openapi({
      description: 'Entry page URL path, or `null` when unavailable.',
      example: '/pricing',
    }),
    utmSource: z.string().nullable().openapi({
      description: 'UTM source of the session.',
      example: 'google',
    }),
    utmMedium: z.string().nullable().openapi({
      description: 'UTM medium of the session.',
      example: 'cpc',
    }),
    utmCampaign: z.string().nullable().openapi({
      description: 'UTM campaign of the session.',
      example: 'spring_launch',
    }),
    utmContent: z.string().nullable().openapi({
      description: 'UTM content of the session.',
      example: 'hero_cta',
    }),
    utmTerm: z.string().nullable().openapi({
      description: 'UTM term of the session.',
      example: 'web analytics',
    }),
  })
  .openapi({
    description: 'Session metadata for a user session.',
  });

export const userEventsResponseSchema = z
  .object({
    period: z
      .object({
        from: apiTimestampSchema.openapi({
          description: 'Resolved UTC start timestamp for the events query window.',
        }),
        to: apiTimestampSchema.openapi({
          description: 'Resolved UTC end timestamp for the events query window.',
        }),
      })
      .openapi({
        description: 'Resolved query period.',
      }),
    pagination: z
      .object({
        limit: z.number().int().min(1).openapi({
          description: 'Applied row limit.',
        }),
        offset: z.number().int().min(0).openapi({
          description: 'Applied row offset.',
        }),
        returned: z.number().int().min(0).openapi({
          description: 'Number of event rows returned in `events`.',
        }),
      })
      .openapi({
        description: 'Pagination metadata.',
      }),
    events: z.array(apiEventItemSchema).openapi({
      description: 'List of user events for the requested page.',
    }),
  })
  .openapi({
    description: 'Successful user events response payload.',
  });

export const userSessionsRequestSchema = z
  .object({
    dateRange: apiDateRangeSchema,
    limit: z
      .number()
      .int()
      .min(1)
      .max(1000)
      .default(100)
      .openapi({ description: 'Limits the number of returned sessions. Max value is 1000.' }),
    offset: z
      .number()
      .int()
      .min(0)
      .default(0)
      .openapi({ description: 'Number of sessions to skip from the start of the result set.' }),
  })
  .superRefine((data, ctx) => {
    checkDateRangeOrder(data.dateRange, ctx);
  })
  .openapi({
    description: 'Request payload for querying one user’s sessions.',
  });

export const userSessionsResponseSchema = z
  .object({
    period: z
      .object({
        from: apiTimestampSchema.openapi({
          description: 'Resolved UTC start timestamp for the sessions query window.',
        }),
        to: apiTimestampSchema.openapi({
          description: 'Resolved UTC end timestamp for the sessions query window.',
        }),
      })
      .openapi({
        description: 'Resolved query period.',
      }),
    pagination: z
      .object({
        limit: z.number().int().min(1).openapi({
          description: 'Applied row limit.',
        }),
        offset: z.number().int().min(0).openapi({
          description: 'Applied row offset.',
        }),
        returned: z.number().int().min(0).openapi({
          description: 'Number of session rows returned in `sessions`.',
        }),
      })
      .openapi({
        description: 'Pagination metadata.',
      }),
    sessions: z.array(apiUserSessionSchema).openapi({
      description: 'List of user sessions for the requested page, newest first.',
    }),
  })
  .openapi({
    description: 'Successful user sessions response payload.',
  });
