import { z } from 'zod';

/**
 * Cap user identifiers below PostgreSQL's 2704-byte B-tree index entry limit
 * (even for 4-byte UTF-8 characters: 512 * 4 = 2048 bytes).
 */
export const MAX_USER_IDENTIFIER_LENGTH = 512;

/**
 * String safe for PostgreSQL/Prisma: rejects NUL bytes (\0) and lone UTF-16 surrogates.
 */
export const pgString = z.string().refine((s) => !s.includes('\0') && s.isWellFormed());

export const userIdentifierSchema = pgString.min(1).max(MAX_USER_IDENTIFIER_LENGTH);
