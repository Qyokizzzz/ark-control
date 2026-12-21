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

export function tribeProtectionIssue(
  map: Pick<import('@common/types').Instance, 'plugins' | 'pid' | 'status'>,
) {
  const report = map.plugins;
  if (!report) return '尚未收到插件检测报告，请确认主机助手已更新并在线。';
  if (report.installed.includes('custom:arkcontroltribeprotection'))
    return '主机助手将部落保护识别为自定义插件，请更新并重启助手。';
  if (!report.installed.includes(TRIBE_PROTECTION_PLUGIN))
    return '未检测到部落保护插件，请在服务端插件管理中检查此地图的安装情况。';
  if (map.status !== 'running' || !map.pid) return '插件已安装，请启动地图并等待加载完成。';
  if (report.pid !== map.pid || !report.loaded)
    return '尚未确认当前地图进程的插件加载状态，请等待助手重新检测。';
  if (!report.loaded.includes(TRIBE_PROTECTION_PLUGIN))
    return '部落保护插件未加载，请检查此地图的 ArkApi 启动日志。';
  return null;
}
