import { describe, expect, it, vi } from 'vitest';
import { createPublicApi } from './index';
import { API_ERROR_CODES } from './utils/errors';

vi.mock('database', () => ({
  dbApiKey: {
    findByKeyHash: vi.fn(),
  },
}));

vi.mock('../utils/redis', () => ({
  getRedisClient: vi.fn(),
}));

type Operation = {
  operationId?: string;
  tags?: string[];
  parameters?: { name?: string; in?: string; $ref?: string }[];
  responses: Record<string, { $ref?: string; headers?: Record<string, unknown> }>;
};

async function getSpec() {
  const response = await createPublicApi().request('/openapi.json');
  expect(response.status).toBe(200);
  return response.json();
}

function getOperations(spec: { paths: Record<string, Record<string, Operation>> }) {
  return Object.entries(spec.paths).flatMap(([path, methods]) =>
    Object.entries(methods).map(([method, operation]) => ({ path, method, operation })),
  );
}

function collectRefs(value: unknown, refs: string[] = []): string[] {
  if (Array.isArray(value)) {
    value.forEach((item) => collectRefs(item, refs));
  } else if (value && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) {
      if (key === '$ref' && typeof item === 'string') {
        refs.push(item);
      } else {
        collectRefs(item, refs);
      }
    }
  }
  return refs;
}

describe('public API OpenAPI spec', () => {
  it('gives every operation a unique operationId and tags', async () => {
    const operations = getOperations(await getSpec());

    expect(
      Object.fromEntries(operations.map(({ path, method, operation }) => [`${method} ${path}`, operation.operationId])),
    ).toEqual({
      'get /v1/projects': 'listProjects',
      'get /v1/project': 'getProject',
      'post /v1/analytics/query': 'queryAnalytics',
      'post /v1/filters/values': 'getFilterValues',
      'post /v1/events/properties': 'listEventProperties',
      'post /v1/users': 'listUsers',
      'get /v1/users/single': 'getUser',
      'post /v1/users/events': 'listUserEvents',
      'post /v1/users/sessions': 'listUserSessions',
      'get /v1/funnels': 'listFunnels',
      'post /v1/funnels/{id}': 'getFunnelResults',
    });
    for (const { operation } of operations) {
      expect(operation.tags?.length).toBeGreaterThan(0);
    }
  });

  it('documents auth as a bearer security scheme instead of a header parameter', async () => {
    const spec = await getSpec();

    expect(spec.components.securitySchemes.bearerAuth).toMatchObject({ type: 'http', scheme: 'bearer' });
    expect(spec.security).toEqual([{ bearerAuth: [] }]);
    expect(spec.servers).toEqual([{ url: 'https://api.vemetric.com' }]);
    for (const { operation } of getOperations(spec)) {
      expect(
        operation.parameters?.some((param) => param.in === 'header' && param.name?.toLowerCase() === 'authorization'),
      ).not.toBe(true);
    }
  });

  it('documents the project header once and uses it on every endpoint that is about one project', async () => {
    const spec = await getSpec();

    expect(spec.components.parameters.ProjectHeader).toMatchObject({
      name: 'X-Vemetric-Project',
      in: 'header',
      required: false,
    });
    for (const { operation } of getOperations(spec)) {
      const usesProjectHeader = operation.parameters?.some(
        (param) => param.$ref === '#/components/parameters/ProjectHeader',
      );
      expect(usesProjectHeader ?? false, operation.operationId).toBe(operation.operationId !== 'listProjects');
    }
  });

  it('points every error response at a shared typed error response', async () => {
    const spec = await getSpec();

    expect(spec.components.schemas.Error.properties.code.enum).toEqual([...API_ERROR_CODES]);
    expect(spec.components.schemas.Error.required).toEqual(['code', 'message']);
    for (const { operation } of getOperations(spec)) {
      for (const [status, response] of Object.entries(operation.responses)) {
        if (Number(status) >= 400) {
          expect(response.$ref).toMatch(/^#\/components\/responses\//);
        }
      }
    }
  });

  it('gives every shared error response an example with its own error code', async () => {
    const spec = await getSpec();
    const exampleCodes = Object.fromEntries(
      Object.entries(
        spec.components.responses as Record<
          string,
          { content: Record<string, { example: { error: { code: string } } }> }
        >,
      ).map(([name, response]) => [name, response.content['application/json'].example.error.code]),
    );

    expect(exampleCodes).toEqual({
      BadRequest: 'VALIDATION_ERROR',
      Unauthorized: 'UNAUTHORIZED',
      Forbidden: 'PLAN_LIMIT_EXCEEDED',
      ProjectNotFound: 'PROJECT_NOT_FOUND',
      UserNotFound: 'USER_NOT_FOUND',
      FunnelNotFound: 'FUNNEL_NOT_FOUND',
      RateLimited: 'RATE_LIMIT_EXCEEDED',
      InternalError: 'INTERNAL_ERROR',
    });
  });

  it('narrows each error response schema to the codes it returns', async () => {
    const spec = await getSpec();
    const responses = spec.components.responses as Record<
      string,
      { content: Record<string, { schema: { $ref: string } }> }
    >;
    const narrowed = Object.fromEntries(
      Object.entries(responses).map(([name, response]) => {
        const schemaName = response.content['application/json'].schema.$ref.replace('#/components/schemas/', '');
        const error = spec.components.schemas[schemaName].properties.error;
        return [name, { codes: error.properties.code.enum, hasDetails: 'details' in error.properties }];
      }),
    );

    expect(narrowed).toEqual({
      BadRequest: { codes: ['VALIDATION_ERROR', 'HTTP_ERROR', 'PROJECT_REQUIRED'], hasDetails: true },
      Unauthorized: { codes: ['UNAUTHORIZED'], hasDetails: false },
      Forbidden: { codes: ['PLAN_LIMIT_EXCEEDED'], hasDetails: false },
      ProjectNotFound: { codes: ['PROJECT_NOT_FOUND'], hasDetails: false },
      UserNotFound: { codes: ['USER_NOT_FOUND', 'PROJECT_NOT_FOUND'], hasDetails: false },
      FunnelNotFound: { codes: ['FUNNEL_NOT_FOUND', 'PROJECT_NOT_FOUND'], hasDetails: false },
      RateLimited: { codes: ['RATE_LIMIT_EXCEEDED'], hasDetails: false },
      InternalError: { codes: ['INTERNAL_ERROR'], hasDetails: false },
    });
  });

  it('points each 404 at the not-found response of its resource', async () => {
    const operations = getOperations(await getSpec());

    expect(
      Object.fromEntries(
        operations
          .filter(({ operation }) => operation.responses['404'])
          .map(({ operation }) => [operation.operationId, operation.responses['404'].$ref]),
      ),
    ).toEqual({
      getProject: '#/components/responses/ProjectNotFound',
      queryAnalytics: '#/components/responses/ProjectNotFound',
      getFilterValues: '#/components/responses/ProjectNotFound',
      listEventProperties: '#/components/responses/ProjectNotFound',
      listUsers: '#/components/responses/ProjectNotFound',
      listFunnels: '#/components/responses/ProjectNotFound',
      getUser: '#/components/responses/UserNotFound',
      listUserEvents: '#/components/responses/UserNotFound',
      listUserSessions: '#/components/responses/UserNotFound',
      getFunnelResults: '#/components/responses/FunnelNotFound',
    });
  });

  it('documents rate limit headers on success, 401 and 429 responses', async () => {
    const spec = await getSpec();

    expect(Object.keys(spec.components.responses.RateLimited.headers)).toEqual([
      'RateLimit-Limit',
      'RateLimit-Remaining',
      'RateLimit-Reset',
      'RateLimit-Policy',
      'Retry-After',
    ]);
    expect(Object.keys(spec.components.responses.Unauthorized.headers)).toEqual(['RateLimit-Policy']);
    for (const { operation } of getOperations(spec)) {
      expect(Object.keys(operation.responses['200'].headers ?? {})).toEqual([
        'RateLimit-Limit',
        'RateLimit-Remaining',
        'RateLimit-Reset',
        'RateLimit-Policy',
      ]);
    }
  });

  it('only uses $refs that resolve within #/components', async () => {
    const spec = await getSpec();

    for (const ref of collectRefs(spec)) {
      expect(ref).toMatch(/^#\/components\//);
      const target = ref
        .slice(2)
        .split('/')
        .reduce((node, key) => node?.[key], spec);
      expect(target, ref).toBeDefined();
    }
  });
});
