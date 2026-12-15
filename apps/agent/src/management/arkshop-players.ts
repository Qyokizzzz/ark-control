const groupName = /^[^\s,]+$/;
const unitSeconds = { day: 86400, hr: 3600, min: 60, sec: 1 } as const;

export function pluginReply(text: string) {
  // ArkApi may reply before the base game sends its generic RCON acknowledgement.
  return text
    .replace(/\0/g, '')
    .replace(/Server received,\s*But no response!!\s*/gi, '')
    .trim();
}

export function parsePoints(text: string): number {
  const reply = pluginReply(text);
  const match = reply.match(/^Player has (\d+) points[.!]?$/i);
  if (!match)
    throw new Error(
      /^Couldn.t get points amount[.!]?$/i.test(reply)
        ? 'ArkShop 无法读取该玩家的余额。请核对 SteamID，并确认玩家进过使用此商店数据库的地图。'
        : 'ArkShop 未返回余额，请确认目标地图已加载 ArkShop 并且 RCON 可用。',
    );
  const value = Number(match[1]);
  if (!Number.isSafeInteger(value) || value > 2147483647)
    throw new Error('ArkShop 余额超出支持范围。');
  return value;
}

type Membership = { active: boolean; remainingSeconds: number } | null;

export function parsePlayerPermissions(text: string) {
  const reply = pluginReply(text)
    .split(/(?:^|\r?\n)Tribe Permissions:/i, 1)[0]!
    .replace(/^(?:Player\s+)?Groups:\s*/i, '')
    .trim();
  const groups = new Map<string, Membership>();
  const invalid = () => new Error('Permissions 未返回可识别的权限组，请检查插件和玩家 SteamID。');
  for (const line of reply.split(/\r?\n/)) {
    const timed = line.trim().match(/^(\S+)\s+-\s+(Ends in|Activates in)\s+(.+)$/i);
    if (timed) {
      const remainingSeconds = timed[3]!.split(/,\s*/).reduce((total, part) => {
        const interval = part.match(/^(\d+)\s+(Day|Hr|Min|Sec)s?$/i);
        if (!interval) throw invalid();
        const unit = interval[2]!.toLowerCase() as keyof typeof unitSeconds;
        return total + Number(interval[1]) * unitSeconds[unit];
      }, 0);
      if (!Number.isSafeInteger(remainingSeconds) || remainingSeconds > 2147483647) throw invalid();
      groups.set(timed[1]!, { active: /^Ends in$/i.test(timed[2]!), remainingSeconds });
      continue;
    }
    for (const group of line
      .split(',')
      .map((part) => part.trim())
      .filter(Boolean)) {
      if (!groupName.test(group)) throw invalid();
      groups.set(group, null);
    }
  }
  if (!groups.size) throw invalid();
  return groups;
}

export function activePermissionGroups(groups: ReturnType<typeof parsePlayerPermissions>) {
  return [...groups].filter(([, membership]) => membership?.active !== false).map(([key]) => key);
}

export { arkShopTimedPoints } from '@ark-control/common';
