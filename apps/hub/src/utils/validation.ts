import { z } from 'zod';

/**
 * Cap user identifiers well below PostgreSQL's 2704-byte B-tree index entry limit
 * (even for 4-byte UTF-8 characters: 512 * 4 = 2048 bytes) while accommodating
 * emails, UUIDs, OAuth subjects, and composite IDs.
 */
export const MAX_USER_IDENTIFIER_LENGTH = 512;

// Matches a lone UTF-16 high surrogate (not followed by a low surrogate) or
// a lone low surrogate (not preceded by a high surrogate). Valid surrogate pairs
// (e.g. emojis) are allowed.
const LONE_SURROGATE_REGEX = /(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])/;

/**
 * Checks whether a string is safe to send to PostgreSQL via Prisma:
 * - No NUL bytes (\u0000), which PostgreSQL rejects with SQLSTATE 22021.
 * - No lone UTF-16 surrogates, which Prisma's query engine rejects during JSON deserialization.
 */
export function isValidDatabaseString(value: string): boolean {
  return !value.includes('\u0000') && !LONE_SURROGATE_REGEX.test(value);
}

export function isValidUserIdentifier(value: string): boolean {
  return value.length >= 1 && value.length <= MAX_USER_IDENTIFIER_LENGTH && isValidDatabaseString(value);
}

export const userIdentifierSchema = z
  .string()
  .min(1)
  .max(MAX_USER_IDENTIFIER_LENGTH)
  .refine(isValidDatabaseString, { message: 'Invalid string encoding' });

/**
 * For endpoints like /e where callers may omit or pass an empty string identifier
 * (which is ignored downstream), while still rejecting oversized or ill-formed values.
 */
export const optionalEventIdentifierSchema = z
  .string()
  .max(MAX_USER_IDENTIFIER_LENGTH)
  .refine(isValidDatabaseString, { message: 'Invalid string encoding' });
