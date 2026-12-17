import type { FunnelStep } from '@vemetric/common/funnel';
import { describe, expect, it } from 'vitest';
import { buildFunnelFilterQuery } from '../../src/utils/filters/funnel-filter';
import {
  buildFunnelStepConditions,
  buildWindowFunnelSubquery,
  getFunnelConversionWindowSeconds,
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

describe('getFunnelConversionWindowSeconds', () => {
  it('defaults to the bounded unlimited window when omitted or invalid', () => {
    expect(getFunnelConversionWindowSeconds()).toBe(UNLIMITED_FUNNEL_WINDOW_SECONDS);
    expect(getFunnelConversionWindowSeconds(null)).toBe(UNLIMITED_FUNNEL_WINDOW_SECONDS);
    expect(getFunnelConversionWindowSeconds('unlimited')).toBe(UNLIMITED_FUNNEL_WINDOW_SECONDS);
    expect(getFunnelConversionWindowSeconds('unknown')).toBe(UNLIMITED_FUNNEL_WINDOW_SECONDS);
  });

  it('returns exact durations in seconds for finite conversion window presets', () => {
    expect(getFunnelConversionWindowSeconds('1hr')).toBe(60 * 60);
    expect(getFunnelConversionWindowSeconds('1day')).toBe(24 * 60 * 60);
    expect(getFunnelConversionWindowSeconds('7days')).toBe(7 * 24 * 60 * 60);
    expect(getFunnelConversionWindowSeconds('30days')).toBe(30 * 24 * 60 * 60);
    expect(getFunnelConversionWindowSeconds('1year')).toBe(365 * 24 * 60 * 60);
  });
});

describe('buildWindowFunnelSubquery', () => {
  it('evaluates strictly within [startDate, endDate), defaults to unlimited, and pushes down step predicates', () => {
    const stepConditions = buildFunnelStepConditions(steps, BigInt(42));
    const sql = buildWindowFunnelSubquery(
      BigInt(42),
      stepConditions,
      new Date('2026-01-01T00:00:00.000Z'),
      new Date('2026-04-01T00:00:00.000Z'),
    );

    expect(sql).toContain(`windowFunnel(${UNLIMITED_FUNNEL_WINDOW_SECONDS})`);
    expect(sql).toContain("AND createdAt >= '2026-01-01 00:00:00.000'");
    expect(sql).toContain("AND createdAt < '2026-04-01 00:00:00.000'");
    expect(sql).toMatch(/AND \(\(.*Signup.*\) OR \(.*SubscriptionCreated.*\)\)/s);
  });

  it('supports narrowing the conversion window within the timeframe', () => {
    const stepConditions = buildFunnelStepConditions(steps, BigInt(42));
    const sql = buildWindowFunnelSubquery(
      BigInt(42),
      stepConditions,
      new Date('2026-01-01T00:00:00.000Z'),
      new Date('2026-04-01T00:00:00.000Z'),
      '7days',
    );

    expect(sql).toContain(`windowFunnel(${7 * 24 * 60 * 60})`);
    expect(sql).toContain("AND createdAt < '2026-04-01 00:00:00.000'");
  });

  it('uses the unlimited conversion window in buildFunnelFilterQuery', () => {
    const query = buildFunnelFilterQuery(
      { type: 'funnel', id: 'f1', step: 1, operator: 'completed' },
      BigInt(42),
      steps,
      new Date('2026-01-01T00:00:00.000Z'),
      new Date('2026-04-01T00:00:00.000Z'),
    );

    expect(query).toContain(`windowFunnel(${UNLIMITED_FUNNEL_WINDOW_SECONDS})`);
  });
});
