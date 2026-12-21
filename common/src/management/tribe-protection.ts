import { z } from 'zod';

export const TRIBE_PROTECTION_PLUGIN = 'ark-control-tribe-protection';
export const TRIBE_PROTECTION_FEATURE = 'tribe-protection-v1';

// Zero tribe targets all tribes. A zero weekday mask denotes an absolute Unix interval.
// Otherwise bit 0 is Monday and times are seconds since Beijing midnight.
export const tribeRuleSchema = z
  .object({
    tribe: z.int().min(0).max(2147483647),
    enabled: z.boolean(),
    days: z.int().min(0).max(127),
    start: z.int().min(0).max(253402300799),
    end: z.int().min(0).max(253402300799),
  })
  .strict()
  .refine(({ days, start, end }) =>
    days ? start < 86400 && end <= 86400 && start !== end : start < end,
  );

export const tribeProtectionSchema = z.object({
  revision: z.int().nonnegative(),
  rules: z.array(tribeRuleSchema).max(200),
});
export type TribeRule = z.infer<typeof tribeRuleSchema>;
export type TribeProtection = z.infer<typeof tribeProtectionSchema>;
export type TribeProtectionView = TribeProtection & {
  tribes: Pick<import('@common/types').Tribe, 'tribeId' | 'name'>[];
};

export function activeTribeRule({ enabled, days, start, end }: TribeRule, now: number) {
  if (!enabled) return false;
  if (!days) return start <= now && now < end;
  const local = now + 28800;
  const weekday = (Math.floor(local / 86400) + 3) % 7;
  const time = local % 86400;
  const today = !!(days & (1 << weekday));
  if (start < end) return today && start <= time && time < end;
  return (today && time >= start) || (!!(days & (1 << ((weekday + 6) % 7))) && time < end);
}
