import type { z } from 'zod';

/**
 * Accepts `null` or `undefined` for optional request fields and normalizes `null` to `undefined`
 * so callers passing nullable values (e.g. `avatarUrl: null`) aren't rejected with 400.
 */
export function optionalField<T extends z.ZodType>(schema: T) {
  return schema
    .nullable()
    .transform((value) => value ?? undefined)
    .optional();
}
