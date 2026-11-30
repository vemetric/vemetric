import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  getEffectiveLastSeenExpression,
  getOnlineSessionsByUserQuery,
  getUserSessionActivityQuery,
  isSessionOnline,
} from '../../src/models/session';

describe('isSessionOnline', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('considers a session at the bucketed activity threshold online', () => {
    vi.setSystemTime(new Date('2026-07-21T12:00:00.000Z'));

    expect(isSessionOnline({ endedAt: '2026-07-21 11:55:30.000' })).toBe(true);
  });

  it('considers a session before the bucketed activity threshold offline', () => {
    vi.setSystemTime(new Date('2026-07-21T12:00:00.000Z'));

    expect(isSessionOnline({ endedAt: '2026-07-21 11:55:29.999' })).toBe(false);
  });

  it('keeps the threshold stable within the same 30-second interval', () => {
    vi.setSystemTime(new Date('2026-07-21T12:00:29.999Z'));

    expect(isSessionOnline({ endedAt: '2026-07-21 11:55:30.000' })).toBe(true);
  });

  it('considers a missing session offline', () => {
    expect(isSessionOnline(null)).toBe(false);
  });
});

describe('getOnlineSessionsByUserQuery', () => {
  it('selects an explicit isOnline flag alongside latest endedAt per active user', () => {
    const query = getOnlineSessionsByUserQuery(BigInt(42));

    expect(query).toContain('SELECT userId, max(endedAt) as lastSessionEndedAt, toUInt8(1) as isOnline');
    expect(query).toContain('WHERE deleted = 0');
    expect(query).toContain('GROUP BY userId');
  });
});

describe('getUserSessionActivityQuery', () => {
  it('scans period and online sessions in one pass when open-ended', () => {
    const query = getUserSessionActivityQuery(BigInt(42), {
      startDate: new Date('2026-07-01T00:00:00.000Z'),
    });

    expect(query).toContain('maxOrNull(endedAt) as lastSessionEndedAt');
    expect(query).toContain('max(toUInt8(endedAt >=');
    expect(query).toContain("AND (endedAt >= '2026-07-01 00:00:00.000' OR endedAt >=");
    expect(query).toContain('AND deleted = 0');
    expect(query).not.toContain('UNION ALL');
  });

  it('bounds lastSessionEndedAt to endDate while keeping live isOnline when endDate is set', () => {
    const query = getUserSessionActivityQuery(BigInt(42), {
      startDate: new Date('2026-01-18T00:00:00.000Z'),
      endDate: new Date('2026-01-19T23:59:59.000Z'),
    });

    expect(query).toContain("max(if(endedAt < '2026-01-19 23:59:59.000', endedAt, NULL)) as lastSessionEndedAt");
    expect(query).toContain("AND endedAt >= '2026-01-18 00:00:00.000'");
    expect(query).toContain("AND startedAt < '2026-01-19 23:59:59.000'");
    expect(query).toContain('UNION ALL');
    expect(query).toContain('max(isOnline) as isOnline');
  });
});

describe('getEffectiveLastSeenExpression', () => {
  it('uses the newer of event and session timestamps for both active and finished sessions when open-ended', () => {
    expect(getEffectiveLastSeenExpression('u.maxEventCreatedAt')).toBe(
      'greatest(u.maxEventCreatedAt, coalesce(s.lastSessionEndedAt, u.maxEventCreatedAt))',
    );
  });

  it('guards session timestamps against exceeding an explicit endDate', () => {
    expect(getEffectiveLastSeenExpression('u.maxEventCreatedAt', new Date('2026-07-21T12:00:00.000Z'))).toBe(
      "if(coalesce(s.lastSessionEndedAt, u.maxEventCreatedAt) < '2026-07-21 12:00:00.000', greatest(u.maxEventCreatedAt, coalesce(s.lastSessionEndedAt, u.maxEventCreatedAt)), u.maxEventCreatedAt)",
    );
  });
});
