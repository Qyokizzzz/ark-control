export const platformShopFeature = 'platform-shop-v2';
import { z } from 'zod';
import { maxCoinChange } from './qq-coin-activities';
const steam = z.string().regex(/^765\d{14}$/);
const base = z.object({ id: z.uuid(), steamId: steam });
export const platformRequestSchema = base
  .extend({
    kind: z.enum([
      'login',
      'buy',
      'sell',
      'kit',
      'buy-kit',
      'reward',
      'adjust',
      'transfer',
      'suicide',
      'courier-send',
      'courier-claim',
      'courier-list',
    ]),
    publicationId: z.uuid().optional(),
    product: z
      .string()
      .regex(/^[a-zA-Z0-9_-]{1,80}$/)
      .optional(),
    quantity: z.number().int().min(1).max(1000000).default(1),
    amount: z.number().int().min(-maxCoinChange).max(maxCoinChange).default(0),
    target: steam.optional(),
    expiresAt: z.number().int().positive(),
  })
  .refine((req) => req.kind === 'courier-send' || req.quantity <= 10000);
export const platformReceiptSchema = base.extend({
  outcome: z.enum(['delivered', 'failed', 'uncertain']),
  reason: z.string().max(256),
});
export type PlatformRequest = z.infer<typeof platformRequestSchema>;
export type PlatformReceipt = z.infer<typeof platformReceiptSchema>;
