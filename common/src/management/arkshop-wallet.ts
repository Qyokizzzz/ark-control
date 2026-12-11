import { z } from 'zod';
import type { GameBranch } from '@common/types';

export const ARKSHOP_WALLET_FEATURE = 'arkshop-wallet-v1';
export const ARKSHOP_GROUP_WALLET_FEATURE = 'arkshop-group-wallet-v2';
export const ARKSHOP_WALLET_NOTICE_TTL_MS = 120_000;

export const arkShopWalletSchema = z.object({
  engine: z.enum(['mysql', 'sqlite']),
  signature: z.string().regex(/^[a-f0-9]{64}$/),
  database: z.string().min(1).max(128),
  table: z.string().regex(/^[A-Za-z0-9_]{1,64}$/),
});
export type ArkShopWallet = z.infer<typeof arkShopWalletSchema>;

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
