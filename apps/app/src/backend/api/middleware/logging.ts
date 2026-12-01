import { isRequestAbortError } from '@vemetric/common/request-abort';
import { createMiddleware } from 'hono/factory';
import { HTTPException } from 'hono/http-exception';
import type { PublicApiHonoEnv } from '../types';
import { logger } from '../utils/api-logger';

export const loggingMiddleware = createMiddleware<PublicApiHonoEnv>(async (c, next) => {
  const start = Date.now();
  let status = 200;

  try {
    await next();
    status = c.res.status;
  } catch (error) {
    if (error instanceof HTTPException) {
      status = error.status;
    } else if (isRequestAbortError(error)) {
      status = 499;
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
