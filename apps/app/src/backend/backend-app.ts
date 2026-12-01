import { trpcServer } from '@hono/trpc-server';
import { readClonedRequestBody } from '@vemetric/common/request-body';
import { getClientIp } from '@vemetric/common/request-ip';
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { csrf } from 'hono/csrf';
import { HTTPException } from 'hono/http-exception';
import { pinoLogger as honoPino } from 'hono-pino';
import { accountRouter } from './routes/account';
import { apiKeysRouter } from './routes/api-keys';
import { billingRouter } from './routes/billing';
import { dashboardRouter } from './routes/dashboard';
import { useEmailRoutes } from './routes/email';
import { eventsRouter } from './routes/events';
import { filtersRouter } from './routes/filters';
import { funnelsRouter } from './routes/funnels';
import { globeRouter } from './routes/globe';
import { useLandingPageMetrics } from './routes/landing-page';
import { oauthRouter } from './routes/oauth';
import { organizationRouter } from './routes/organization';
import { paddleWebhookHandler } from './routes/paddle';
import { projectsRouter } from './routes/projects';
import { savedFiltersRouter } from './routes/saved-filters';
import { usersRouter } from './routes/users';
import type { HonoContext, HonoContextVars } from './types';
import { auth, TRUSTED_ORIGINS } from './utils/auth';
import { logger } from './utils/backend-logger';
import { publicProcedure, router } from './utils/trpc';

export const trpcRouter = router({
  account: accountRouter,
  apiKeys: apiKeysRouter,
  dashboard: dashboardRouter,
  events: eventsRouter,
  filters: filtersRouter,
  funnels: funnelsRouter,
  globe: globeRouter,
  oauth: oauthRouter,
  projects: projectsRouter,
  savedFilters: savedFiltersRouter,
  organization: organizationRouter,
  billing: billingRouter,
  users: usersRouter,

  up: publicProcedure.query(() => {}),
});

export function createBackendApp() {
  const backendApp = new Hono<{ Variables: HonoContextVars }>();

  backendApp.use(
    honoPino({
      pino: logger,
      http: {
        onReqBindings: (c) => {
          return {
            url: c.req.path,
            method: c.req.method,
            headers: {
              'v-host': c.req.header('v-host') || '',
              'v-referrer': c.req.header('v-referrer') || '',
              'v-sdk': c.req.header('v-sdk') || '',
              'v-sdk-version': c.req.header('v-sdk-version') || '',
            },
          };
        },
        onResLevel: (c) => {
          if (c.error) {
            if (c.error instanceof HTTPException) {
              if (c.error.status === 200) {
                return 'trace';
              }
              // Client errors (4xx) are expected - log at warn level, not error
              if (c.error.status >= 400 && c.error.status < 500) {
                return 'warn';
              }
            }
            return 'error';
          }

          return 'trace';
        },
      },
    }),
  );

  backendApp.use('*', async (context, next) => {
    const bodyResult = await readClonedRequestBody(context.req.raw);
    if (bodyResult.status === 'aborted') {
      return new Response(null, { status: 499 });
    }
    if (bodyResult.status === 'error') {
      logger.error({ err: bodyResult.err }, 'Error while cloning and reading req body content');
    }
    const content = bodyResult.status === 'ok' ? bodyResult.content : '';
    const url = bodyResult.url;

    await next();

    if (context.error) {
      // Skip logging for expected client errors (4xx)
      if (context.error instanceof HTTPException && context.error.status >= 400 && context.error.status < 500) {
        return;
      }
      logger.error({ url, err: context.error, reqContent: content }, 'An error occured');
    }
  });

  backendApp.use('*', async (context, next) => {
    const session = await auth.api.getSession({ headers: context.req.raw.headers });

    if (!session) {
      context.set('user', null);
      context.set('session', null);
      return next();
    }

    context.set('user', session.user);
    context.set('session', session.session);
    return next();
  });

  const appCors = cors({ credentials: true, origin: TRUSTED_ORIGINS });
  const appCsrf = csrf({ origin: TRUSTED_ORIGINS });
  // OAuth endpoints that MCP clients call directly, also from browsers (e.g. the MCP Inspector). They don't use cookies
  // (PKCE or client authentication instead), so they're open to every origin and CSRF protection doesn't apply.
  const oauthClientCors = cors({ origin: '*' });
  const isOauthClientEndpoint = (path: string) =>
    /\/auth\/oauth2\/(token|register|revoke|introspect|userinfo)$/.test(path);

  backendApp.use('*', (c, next) => (isOauthClientEndpoint(c.req.path) ? oauthClientCors(c, next) : appCors(c, next)));
  backendApp.use('*', (c, next) => (isOauthClientEndpoint(c.req.path) ? next() : appCsrf(c, next)));

  backendApp.use('*', async (c, next) => {
    await next();
    if (!c.res.headers.has('Cache-Control')) {
      c.header('Cache-Control', 'no-store');
    }
  });

  backendApp.get('/up', ({ text }) => text('', 200));

  useEmailRoutes(backendApp);
  useLandingPageMetrics(backendApp);

  backendApp.on(['POST', 'GET'], '/auth/**', (c) => {
    return auth.handler(c.req.raw);
  });

  backendApp.post('/takeapaddle', paddleWebhookHandler);

  backendApp.use(
    '/trpc/*',
    trpcServer({
      endpoint: '/_api/trpc',
      router: trpcRouter,
      createContext: (_opts, c: HonoContext) => ({
        var: {
          ipAddress: getClientIp(c) ?? null,
          session: c.get('session'),
          user: c.get('user'),
        },
      }),
      onError: ({ error, path, input }) => {
        // Only log actual server errors, not expected client errors (UNAUTHORIZED, FORBIDDEN, NOT_FOUND, BAD_REQUEST)
        const clientErrorCodes = ['UNAUTHORIZED', 'FORBIDDEN', 'NOT_FOUND', 'BAD_REQUEST'];
        if (clientErrorCodes.includes(error.code)) {
          return;
        }
        logger.error({ err: error, path, input }, 'An error occured');
      },
    }),
  );

  return backendApp;
}
