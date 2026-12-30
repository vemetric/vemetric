import { dbProject } from 'database';
import type { Context } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { logger } from './logger';
import { isValidDatabaseString } from './validation';

export async function getProjectByToken(context: Context, bodyData: any) {
  const { req } = context;
  let token = req.header('Token');
  if (!token) {
    try {
      // we're falling back to reading it from the body because of beacon requests where we can't send it via the header
      token = bodyData['Token'];
    } catch (err) {
      logger.error({ err, 'req.path': req.path }, 'Failed to get token from body.');
    }

    if (!token) {
      throw new HTTPException(401);
    }
  }

  // The body is user-controlled JSON: an object like { startsWith: 'a' } would become a Prisma filter,
  // and NUL bytes / lone UTF-16 surrogates would fail in PostgreSQL / Prisma instead of returning 401.
  if (typeof token !== 'string' || !isValidDatabaseString(token)) {
    throw new HTTPException(401);
  }

  const project = await dbProject.findByToken(token);
  if (!project) {
    throw new HTTPException(401);
  }

  return project;
}
