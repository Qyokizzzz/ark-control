export const platformShopFeature = 'platform-shop-v2';
import { z } from 'zod';
import { maxCoinChange } from './qq-coin-activities';
const steam = z.string().regex(/^765\d{14}$/);
const base = z.object({ id: z.uuid(), steamId: steam });
export const platformRequestSchema = base.extend({
  kind: z.enum(['login', 'buy', 'sell', 'kit', 'buy-kit', 'reward', 'adjust', 'transfer']),
  publicationId: z.uuid().optional(),
  product: z
    .string()
    .regex(/^[a-zA-Z0-9_-]{1,80}$/)
    .optional(),
  quantity: z.number().int().min(1).max(10000).default(1),
  amount: z.number().int().min(-maxCoinChange).max(maxCoinChange).default(0),
  target: steam.optional(),
  groups: z.array(z.string().max(100)).max(100).default([]),
  expiresAt: z.number().int().positive(),
});
export const platformReceiptSchema = base.extend({
  outcome: z.enum(['delivered', 'failed', 'uncertain']),
  reason: z.string().max(256),
});
export type PlatformRequest = z.infer<typeof platformRequestSchema>;
export type PlatformReceipt = z.infer<typeof platformReceiptSchema>;
