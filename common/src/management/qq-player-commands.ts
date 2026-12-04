import { z } from 'zod';
import { playerEventSchema, steamIdSchema } from './player-events';

export const QQ_COMMANDS_PLUGIN = 'ark-control-qq-commands';
export const QQ_COMMANDS_FEATURE = 'qq-player-commands-v1';
export const qqCommandsReplyCommand = 'ArkControl.QqReply';
export const qqCommandsReplyTag = 'ARK_CONTROL_QQ_COMMANDS_V1';

export const nativePlayerCommandSchema = playerEventSchema.extend({
  stream: z.literal('commands'),
  kind: z.enum(['bind', 'welcome', 'check-in', 'lottery', 'profile']),
  qq: z
    .string()
    .regex(/^[1-9]\d{4,11}$/)
    .optional(),
});
export const playerPresenceEventSchema = playerEventSchema.extend({
  stream: z.literal('presence'),
});
export const qqPlayerEventSchema = z.union([nativePlayerCommandSchema, playerPresenceEventSchema]);
export const qqPlayerBatchSchema = z.object({
  instanceId: z.uuid(),
  events: z.array(qqPlayerEventSchema).min(1).max(128),
});
export type NativePlayerCommand = z.infer<typeof nativePlayerCommandSchema>;
export type PlayerPresenceEvent = z.infer<typeof playerPresenceEventSchema>;
export type QqPlayerBatch = z.infer<typeof qqPlayerBatchSchema>;

export const playerLinkSettingsSchema = z.object({
  scopeId: z.string().min(1).max(112),
  revision: z.number().int().nonnegative().default(0),
  groupId: z.uuid(),
  welcomeCoins: z.number().int().min(0).max(100000000),
  checkInCoins: z.number().int().min(0).max(100000000),
  lottery: z
    .array(
      z.object({
        coins: z.number().int().min(0).max(100000000),
        weight: z.number().int().min(1).max(10000),
      }),
    )
    .max(30),
  moderatorSteamIds: z.array(steamIdSchema).max(50),
});

export type PlayerLinkSettings = z.infer<typeof playerLinkSettingsSchema>;
export interface PlayerLink {
  id: string;
  scopeId: string;
  groupId: string;
  steamId: string;
  qqNumber: string;
  nickname: string | null;
  memberOpenId: string;
  boundAt: string;
}
export type PlayerLinkSummary = Omit<PlayerLink, 'memberOpenId'>;
export interface PlayerLinkView {
  settings: PlayerLinkSettings | null;
  revision: number;
  otherBot: boolean;
  links: PlayerLinkSummary[];
  groups: { id: string; name: string; groupNumber: string }[];
  canConfigure: boolean;
}
