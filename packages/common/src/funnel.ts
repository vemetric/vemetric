import { z } from 'zod';
import { eventFilterSchema, pageFilterSchema } from './filters';

export const FUNNEL_CONVERSION_WINDOWS = [
  'unlimited',
  '1hr',
  '1day',
  '7days',
  '14days',
  '30days',
  '90days',
  '180days',
  '1year',
] as const;

export type FunnelConversionWindow = (typeof FUNNEL_CONVERSION_WINDOWS)[number];

export const DEFAULT_FUNNEL_CONVERSION_WINDOW: FunnelConversionWindow = 'unlimited';

export const funnelConversionWindowSchema = z.enum(FUNNEL_CONVERSION_WINDOWS);

export const FUNNEL_CONVERSION_WINDOW_DATA: Record<
  FunnelConversionWindow,
  { label: string; inlineLabel: string; seconds: number | null }
> = {
  unlimited: { label: 'Unlimited', inlineLabel: 'at any time', seconds: null },
  '1hr': { label: '1 hour', inlineLabel: 'within 1 hour', seconds: 60 * 60 },
  '1day': { label: '1 day', inlineLabel: 'within 1 day', seconds: 24 * 60 * 60 },
  '7days': { label: '7 days', inlineLabel: 'within 7 days', seconds: 7 * 24 * 60 * 60 },
  '14days': { label: '14 days', inlineLabel: 'within 14 days', seconds: 14 * 24 * 60 * 60 },
  '30days': { label: '30 days', inlineLabel: 'within 30 days', seconds: 30 * 24 * 60 * 60 },
  '90days': { label: '90 days', inlineLabel: 'within 90 days', seconds: 90 * 24 * 60 * 60 },
  '180days': { label: '180 days', inlineLabel: 'within 180 days', seconds: 180 * 24 * 60 * 60 },
  '1year': { label: '1 year', inlineLabel: 'within 1 year', seconds: 365 * 24 * 60 * 60 },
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
