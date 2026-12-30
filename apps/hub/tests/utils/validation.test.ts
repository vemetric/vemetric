import { describe, expect, it } from 'vitest';
import {
  MAX_USER_IDENTIFIER_LENGTH,
  isValidDatabaseString,
  isValidUserIdentifier,
  optionalEventIdentifierSchema,
  userIdentifierSchema,
} from '../../src/utils/validation';

describe('validation', () => {
  describe('isValidDatabaseString', () => {
    it.each(['alice@example.com', 'user_123-abc', "o'brien; SELECT 1--", 'ユーザー-üser', 'user-🚀-🎉', ''])(
      'accepts valid UTF-8 string %j',
      (value) => {
        expect(isValidDatabaseString(value)).toBe(true);
      },
    );

    it.each([
      ['NUL byte in middle', 'a\u0000b'],
      ['NUL byte alone', '\u0000'],
      ['lone high surrogate in middle', 'a\uD800b'],
      ['lone high surrogate at end', 'a\uD800'],
      ['lone low surrogate in middle', 'a\uDC00b'],
      ['lone low surrogate at start', '\uDC00a'],
      ['reversed surrogate pair', '\uDC00\uD800'],
      ['lone high surrogate before valid pair', '\uD83D\uD83D\uDE80'],
      ['lone low surrogate after valid pair', '\uD83D\uDE80\uDE80'],
    ])('rejects %s', (_label, value) => {
      expect(isValidDatabaseString(value)).toBe(false);
    });
  });

  describe('isValidUserIdentifier / userIdentifierSchema', () => {
    it('accepts non-empty strings up to MAX_USER_IDENTIFIER_LENGTH including valid surrogate pairs', () => {
      expect(isValidUserIdentifier('a')).toBe(true);
      expect(isValidUserIdentifier('a'.repeat(MAX_USER_IDENTIFIER_LENGTH))).toBe(true);
      expect(isValidUserIdentifier('user-🚀')).toBe(true);
      expect(userIdentifierSchema.safeParse('a'.repeat(MAX_USER_IDENTIFIER_LENGTH)).success).toBe(true);
      expect(userIdentifierSchema.safeParse('user-🚀').success).toBe(true);
    });

    it.each([
      ['empty string', ''],
      ['oversized string', 'a'.repeat(MAX_USER_IDENTIFIER_LENGTH + 1)],
      ['NUL byte', 'a\u0000b'],
      ['lone high surrogate', 'a\uD800b'],
      ['lone low surrogate', 'a\uDC00b'],
    ])('rejects %s', (_label, value) => {
      expect(isValidUserIdentifier(value)).toBe(false);
      expect(userIdentifierSchema.safeParse(value).success).toBe(false);
    });
  });

  describe('optionalEventIdentifierSchema', () => {
    it('accepts empty string and valid identifiers', () => {
      expect(optionalEventIdentifierSchema.safeParse('').success).toBe(true);
      expect(optionalEventIdentifierSchema.safeParse('user-🚀').success).toBe(true);
      expect(optionalEventIdentifierSchema.safeParse('a'.repeat(MAX_USER_IDENTIFIER_LENGTH)).success).toBe(true);
    });

    it.each([
      ['oversized string', 'a'.repeat(MAX_USER_IDENTIFIER_LENGTH + 1)],
      ['NUL byte', 'a\u0000b'],
      ['lone high surrogate', 'a\uD800b'],
      ['lone low surrogate', 'a\uDC00b'],
    ])('rejects %s', (_label, value) => {
      expect(optionalEventIdentifierSchema.safeParse(value).success).toBe(false);
    });
  });
});
