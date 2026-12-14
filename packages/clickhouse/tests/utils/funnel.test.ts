import type { FunnelStep } from '@vemetric/common/funnel';
import { describe, expect, it } from 'vitest';
import { buildFunnelFilterQuery } from '../../src/utils/filters/funnel-filter';
import {
  buildFunnelStepConditions,
  buildWindowFunnelSubquery,
  resolveFunnelWindow,
  UNLIMITED_FUNNEL_WINDOW_SECONDS,
} from '../../src/utils/funnel';

const steps: FunnelStep[] = [
  {
    id: 'step-1',
    name: 'Signup',
    filter: {
      type: 'event',
      nameFilter: { operator: 'is', value: 'Signup' },
    },
  },
  {
    id: 'step-2',
    name: 'SubscriptionCreated',
    filter: {
      type: 'event',
      nameFilter: { operator: 'is', value: 'SubscriptionCreated' },
    },
  },
];

describe('resolveFunnelWindow', () => {
  it('defaults to 30 days when conversionWindow is omitted', () => {
    const now = new Date('2026-12-14T12:00:00.000Z');
    const resolved = resolveFunnelWindow({
      endDate: new Date('2026-06-01T00:00:00.000Z'),
      stepCount: 2,
      now,
    });

    expect(resolved.conversionWindow).toBe('30days');
    expect(resolved.windowSeconds).toBe(30 * 24 * 60 * 60);
    expect(resolved.scanEndDate?.toISOString()).toBe('2026-07-01T00:00:00.000Z');
  });

  it('caps lookahead at now when endDate + window exceeds now', () => {
    const now = new Date('2026-12-14T12:00:00.000Z');
    const resolved = resolveFunnelWindow({
      conversionWindow: '90days',
      endDate: new Date('2026-12-01T00:00:00.000Z'),
      stepCount: 2,
      now,
    });

    expect(resolved.windowSeconds).toBe(90 * 24 * 60 * 60);
    expect(resolved.scanEndDate?.toISOString()).toBe(now.toISOString());
  });

  it('uses a bounded safe duration and scans up to now for unlimited', () => {
    const now = new Date('2026-12-14T12:00:00.000Z');
    const resolved = resolveFunnelWindow({
      conversionWindow: 'unlimited',
      endDate: new Date('2026-03-01T00:00:00.000Z'),
      stepCount: 2,
      now,
    });

    expect(resolved.conversionWindow).toBe('unlimited');
    expect(resolved.windowSeconds).toBe(UNLIMITED_FUNNEL_WINDOW_SECONDS);
    expect(resolved.scanEndDate?.toISOString()).toBe(now.toISOString());
  });

  it('does not add lookahead for single-step funnels', () => {
    const endDate = new Date('2026-06-01T00:00:00.000Z');
    const resolved = resolveFunnelWindow({
      conversionWindow: '1year',
      endDate,
      stepCount: 1,
      now: new Date('2026-12-14T12:00:00.000Z'),
    });

    expect(resolved.scanEndDate?.toISOString()).toBe(endDate.toISOString());
  });

  it('leaves scanEndDate undefined for open-ended relative ranges', () => {
    const resolved = resolveFunnelWindow({
      conversionWindow: '1year',
      endDate: undefined,
      stepCount: 2,
    });

    expect(resolved.windowSeconds).toBe(365 * 24 * 60 * 60);
    expect(resolved.scanEndDate).toBeUndefined();
  });
});

describe('buildWindowFunnelSubquery', () => {
  it('bounds Step 1 to endDate, scans lookahead in WHERE, and pushes down step predicates', () => {
    const stepConditions = buildFunnelStepConditions(steps, BigInt(42));
    const sql = buildWindowFunnelSubquery(
      BigInt(42),
      stepConditions,
      new Date('2026-01-01T00:00:00.000Z'),
      new Date('2026-04-01T00:00:00.000Z'),
      '1year',
      undefined,
      undefined,
      new Date('2026-12-14T00:00:00.000Z'),
    );

    expect(sql).toContain(`windowFunnel(${365 * 24 * 60 * 60})`);
    // Outer WHERE scans up to min(endDate + 1 year, now) = 2026-12-14
    expect(sql).toContain("AND createdAt >= '2026-01-01 00:00:00.000'");
    expect(sql).toContain("AND createdAt < '2026-12-14 00:00:00.000'");
    // Step 1 stays bounded to endDate = 2026-04-01
    expect(sql).toContain("AND createdAt < '2026-04-01 00:00:00.000'");
    // Step predicates pushed down into WHERE before GROUP BY userId
    expect(sql).toMatch(
      /AND \(\(\(.*Signup.*\) AND createdAt < '2026-04-01 00:00:00\.000'\) OR \(.*SubscriptionCreated.*\)\)/s,
    );
  });

  it('forwards conversionWindow through buildFunnelFilterQuery', () => {
    const query = buildFunnelFilterQuery(
      { type: 'funnel', id: 'f1', step: 1, operator: 'completed' },
      BigInt(42),
      steps,
      new Date('2026-01-01T00:00:00.000Z'),
      new Date('2026-02-01T00:00:00.000Z'),
      '180days',
    );

    expect(query).toContain(`windowFunnel(${180 * 24 * 60 * 60})`);
  });
});
