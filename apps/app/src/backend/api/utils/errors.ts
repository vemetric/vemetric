import { isRequestAbortError } from '@vemetric/common/request-abort';
import type { Context } from 'hono';
import { HTTPException } from 'hono/http-exception';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import type { z } from 'zod';
import { logger } from './api-logger';
import type { PublicApiHonoEnv } from '../types';

/**
 * Every machine-readable error code the public API can return in `error.code`.
 * Documented as the enum of the `Error` schema in the OpenAPI spec.
 */
export const API_ERROR_CODES = [
  'VALIDATION_ERROR',
  'UNAUTHORIZED',
  'PLAN_LIMIT_EXCEEDED',
  'NOT_FOUND',
  'USER_NOT_FOUND',
  'FUNNEL_NOT_FOUND',
  'PROJECT_REQUIRED',
  'PROJECT_NOT_FOUND',
  'RATE_LIMIT_EXCEEDED',
  'HTTP_ERROR',
  'INTERNAL_ERROR',
] as const;

export type ApiErrorCode = (typeof API_ERROR_CODES)[number];

export function createErrorBody(code: ApiErrorCode, message: string) {
  return { error: { code, message } };
}

export class ApiError extends HTTPException {
  code: ApiErrorCode;

  constructor(status: ContentfulStatusCode, code: ApiErrorCode, message: string) {
    super(status, { message });
    this.code = code;
  }
}

export function createValidationErrorResponse(issues: z.core.$ZodIssue[]) {
  return {
    error: {
      code: 'VALIDATION_ERROR' as const,
      message: 'Invalid request parameters',
      details: issues.map((issue) => ({
        field: issue.path.join('.'),
        message: issue.message,
      })),
    },
  };
}

/** The `error.code` an error is reported with, by the REST API and the MCP server. */
export function getErrorCode(error: unknown): ApiErrorCode {
  if (error instanceof ApiError) {
    return error.code;
  }

  if (error instanceof HTTPException) {
    return 'HTTP_ERROR';
  }

  return 'INTERNAL_ERROR';
}

export function errorHandler(err: Error, c: Context<PublicApiHonoEnv>) {
  if (isRequestAbortError(err) || (err instanceof HTTPException && err.status === 400 && c.req.raw.signal?.aborted)) {
    return new Response(null, { status: 499 });
  }

  if (err instanceof HTTPException) {
    return c.json(createErrorBody(getErrorCode(err), err.message), err.status);
  }

  const apiKey = c.var.apiKey;
  const project = c.var.project;
  logger.error(
    {
      method: c.req.method,
      path: c.req.path,
      queryParams: c.req.query(),
      apiKeyId: apiKey?.id,
      organizationId: apiKey?.organizationId,
      projectId: project?.id,
      err,
    },
    'Unhandled public API error',
  );
  return c.json(createErrorBody('INTERNAL_ERROR', 'An unexpected error occurred'), 500);
}
