export const platformShopFeature = 'platform-shop-v2';
import { z } from 'zod';
import { maxCoinChange } from './qq-coin-activities';
const steam = z.string().regex(/^765\d{14}$/);
const base = z.object({ id: z.uuid(), steamId: steam });
export const shopOrderPlayerSchema = z.object({
  gameName: z.string().max(128).optional(),
  characterId: z
    .string()
    .regex(/^\d{1,20}$/)
    .optional(),
  tribeName: z.string().max(128).optional(),
  tribeId: z
    .string()
    .regex(/^\d{1,20}$/)
    .optional(),
  ip: z.preprocess(
    (value) =>
      typeof value === 'string'
        ? value.replace(/^\[([^\]]+)\](?::\d+)?$/, '$1').replace(/^(\d+\.\d+\.\d+\.\d+):\d+$/, '$1')
        : value,
    z.union([z.ipv4(), z.ipv6()]).optional().catch(undefined),
  ),
  machineId: z.string().min(1).max(128).optional(),
  mac: z
    .string()
    .regex(/^(?:[a-f0-9]{2}[:-]){5}[a-f0-9]{2}$/i)
    .optional()
    .catch(undefined),
});
export const platformRequestSchema = base
  .extend({
    kind: z.enum([
      'login',
      'buy',
      'delivered-buy',
      'restricted-attempt',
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
    supportsLocalSales: z.boolean().optional(),
    restrictionId: z.uuid().optional(),
    accountVersion: z.number().int().nonnegative().optional(),
    rejectedInput: z
      .object({
        product: z.string().max(128),
        quantity: z.number().int().min(-2147483648).max(2147483647),
      })
      .optional(),
    product: z
      .string()
      .regex(/^[a-zA-Z0-9_-]{1,80}$/)
      .optional(),
    quantity: z.number().int().min(1).max(1000000).default(1),
    amount: z.number().int().min(-maxCoinChange).max(maxCoinChange).default(0),
    target: steam.optional(),
    player: shopOrderPlayerSchema.optional(),
    occurredAt: z.number().int().positive().optional(),
    before: z.number().int().min(-2147483648).max(2147483647).optional(),
    after: z
      .number()
      .int()
      .min(-2147483648 - maxCoinChange)
      .max(2147483647)
      .optional(),
    expiresAt: z.number().int().positive(),
  })
  .refine((req) => req.kind === 'courier-send' || req.quantity <= 10000)
  .refine(
    (req) => req.kind !== 'restricted-attempt' || Boolean(req.rejectedInput && req.occurredAt),
  )
  .refine(
    (req) =>
      req.kind !== 'delivered-buy' ||
      Boolean(
        req.publicationId &&
        req.product &&
        req.occurredAt &&
        req.amount > 0 &&
        req.before !== undefined &&
        req.before >= req.amount &&
        req.after === req.before - req.amount,
      ),
  );
export const platformReceiptSchema = base.extend({
  outcome: z.enum(['delivered', 'failed', 'uncertain']),
  reason: z.string().max(256),
});
export type PlatformRequest = z.infer<typeof platformRequestSchema>;
export type PlatformReceipt = z.infer<typeof platformReceiptSchema>;
