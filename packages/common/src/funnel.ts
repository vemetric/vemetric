import { z } from 'zod';
import { eventFilterSchema, pageFilterSchema } from './filters';

export const FUNNEL_CONVERSION_WINDOWS = [
  '1hr',
  '1day',
  '7days',
  '14days',
  '30days',
  '90days',
  '180days',
  '1year',
  'unlimited',
] as const;

export type FunnelConversionWindow = (typeof FUNNEL_CONVERSION_WINDOWS)[number];

export const DEFAULT_FUNNEL_CONVERSION_WINDOW: FunnelConversionWindow = '30days';

export const funnelConversionWindowSchema = z.enum(FUNNEL_CONVERSION_WINDOWS);

export const FUNNEL_CONVERSION_WINDOW_DATA: Record<
  FunnelConversionWindow,
  { label: string; shortLabel: string; seconds: number | null }
> = {
  '1hr': { label: '1 hour', shortLabel: '1h', seconds: 60 * 60 },
  '1day': { label: '1 day', shortLabel: '1d', seconds: 24 * 60 * 60 },
  '7days': { label: '7 days', shortLabel: '7d', seconds: 7 * 24 * 60 * 60 },
  '14days': { label: '14 days', shortLabel: '14d', seconds: 14 * 24 * 60 * 60 },
  '30days': { label: '30 days', shortLabel: '30d', seconds: 30 * 24 * 60 * 60 },
  '90days': { label: '90 days', shortLabel: '90d', seconds: 90 * 24 * 60 * 60 },
  '180days': { label: '180 days', shortLabel: '180d', seconds: 180 * 24 * 60 * 60 },
  '1year': { label: '1 year', shortLabel: '1y', seconds: 365 * 24 * 60 * 60 },
  unlimited: { label: 'Unlimited', shortLabel: 'Unlimited', seconds: null },
};

export function normalizeFunnelConversionWindow(value?: string | null): FunnelConversionWindow {
  if (value && (FUNNEL_CONVERSION_WINDOWS as readonly string[]).includes(value)) {
    return value as FunnelConversionWindow;
  }

  return DEFAULT_FUNNEL_CONVERSION_WINDOW;
}

export const funnelStepSchema = z.object({
  id: z.string().min(3),
  name: z.string(),
  filter: z.union([pageFilterSchema, eventFilterSchema]),
});

export type FunnelStep = z.infer<typeof funnelStepSchema>;
