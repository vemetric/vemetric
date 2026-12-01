import { readClonedRequestBody } from '@vemetric/common/request-body';
import { createMiddleware } from 'hono/factory';
import { HTTPException } from 'hono/http-exception';
import type { PublicApiHonoEnv } from '../types';
import { logger } from '../utils/api-logger';

export const loggingMiddleware = createMiddleware<PublicApiHonoEnv>(async (c, next) => {
  const start = Date.now();
  let status = 200;

  const bodyResult = await readClonedRequestBody(c.req.raw);
  if (bodyResult.status === 'aborted') {
    return new Response(null, { status: 499 });
  }
  if (bodyResult.status === 'error') {
    logger.error({ err: bodyResult.err }, 'Error while cloning and reading public API req body content');
  }
  c.set('requestContent', bodyResult.status === 'ok' ? bodyResult.content : '');

  try {
    await next();
    status = c.res.status;
  } catch (error) {
    if (error instanceof HTTPException) {
      status = error.status;
    } else {
      status = 500;
    }

    throw error;
  } finally {
    const apiKey = c.get('apiKey');
    const project = c.get('project');

    logger.info({
      type: 'api.request',
      method: c.req.method,
      path: c.req.path,
      status,
      latencyMs: Date.now() - start,
      apiKeyId: apiKey?.id,
      organizationId: apiKey?.organizationId,
      projectId: project?.id,
    });
  }
});
