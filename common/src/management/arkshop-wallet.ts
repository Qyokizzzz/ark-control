import { z } from 'zod';
import type { GameBranch } from '@common/types';

export const ARKSHOP_WALLET_FEATURE = 'arkshop-wallet-v1';
export const ARKSHOP_GROUP_WALLET_FEATURE = 'arkshop-group-wallet-v2';
export const ARKSHOP_SHARED_WALLET_FEATURE = 'arkshop-shared-wallet-v3';
export const ARKSHOP_WALLET_NOTICE_TTL_MS = 120_000;

export const arkShopWalletSchema = z.object({
  engine: z.enum(['mysql', 'sqlite']),
  signature: z.string().regex(/^[a-f0-9]{64}$/),
  database: z.string().min(1).max(128),
  table: z.string().regex(/^[A-Za-z0-9_]{1,64}$/),
});
export type ArkShopWallet = z.infer<typeof arkShopWalletSchema>;

export const arkShopMysqlConnectionSchema = z.object({
  UseMysql: z.literal(true),
  MysqlHost: z
    .string()
    .trim()
    .min(1)
    .max(253)
    .transform((host) => host.toLowerCase()),
  MysqlPort: z.number().int().min(1).max(65535),
  MysqlUser: z.string().max(256),
  MysqlPass: z.string().max(4096),
  MysqlDB: z.string().min(1).max(128),
  MysqlPlayersTable: z.string().regex(/^[A-Za-z0-9_]{1,64}$/),
});
export type ArkShopMysqlConnection = z.infer<typeof arkShopMysqlConnectionSchema>;

export interface ArkShopWalletBinding extends ArkShopWallet {
  id: string;
  hostId: string;
  instanceId?: string; // Retained for upgrading bindings made by earlier agents.
  groupWallet?: true;
  scopeName?: string;
  branch?: GameBranch;
  checkedAt: string;
}

export const isGroupWalletTask = (task: { kind: string; payload: Record<string, unknown> }) =>
  ['wallet-bind', 'coins', 'sync'].includes(task.kind) && task.payload.groupWallet === true;

export const isArkShopDatabaseTask = (task: { kind: string; payload: Record<string, unknown> }) =>
  task.kind === 'wallet-bind' ||
  ((task.kind === 'coins' || task.kind === 'sync') &&
    typeof task.payload.walletSignature === 'string');
