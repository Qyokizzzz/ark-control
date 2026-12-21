import { defaultPlayerCommandAliases, playerCommandName, shopRecord } from '@ark-control/common';
import type { Json, PlayerLinkSettings } from '@ark-control/common';
import type { Connection, Database } from '@/infrastructure';

export const isHelp = (word: string) => playerCommandName(word) === '帮助';

export async function playerHelp(
  db: Database,
  connection: Connection,
  scopeId: string,
  settings: PlayerLinkSettings | null,
  page: string,
) {
  const publication = (await db.get('shop-publications', scopeId, connection))?.publicationId;
  const shop = publication ? await db.get('shop-history', publication, connection) : null;
  return formatHelp(settings, page, shop?.scopeId === scopeId ? shop.config : undefined);
}

export function formatHelp(
  settings: PlayerLinkSettings | null,
  page = '',
  config?: Record<string, Json>,
) {
  const names = settings?.aliases ?? defaultPlayerCommandAliases;
  const messages = shopRecord(config?.Messages);
  const cmd = (key: string, fallback: string) => {
    const value = messages[key + 'Cmd'];
    return typeof value === 'string' && /^\/[\p{L}\p{N}_-]{1,30}$/u.test(value)
      ? value
      : '/' + fallback;
  };
  const suicide = settings?.suicide;
  const price = suicide?.prices;
  const disabled = (enabled?: boolean) => (enabled === false ? '（未开启）' : '');
  const tradeNote =
    shopRecord(config?.General).UseOriginalTradeCommandWithUI === true
      ? ''
      : '（ArkShopUI 模式改用 SteamID）';
  function sections(all: boolean) {
    const aliases = (items: string[], prefix = '') =>
      (all ? items : items.slice(0, 1)).map((name) => prefix + playerCommandName(name)).join('、');
    const n = (key: keyof typeof names) => aliases(names[key]);
    return [
      [
        '【1 游戏内和 QQ 群】',
        '游戏内 /帮助，QQ群 @机器人 帮助。加页码 1–4 分页查看。游戏内以下指令加 /。',
        ...(!settings ? ['本服暂未配置群指令，以下为默认名称。'] : []),
        n('welcome') + ' 领取新手礼包',
        n('check-in') + ' 领取打卡奖励',
        n('lottery') +
          ' 参与抽奖' +
          (settings?.lotteryCostCoins ? '（每次 ' + settings.lotteryCostCoins + ' 金币）' : ''),
        n('red-packet-claim') + ' 领取红包',
        n('coin-double') + ' 金额' + disabled(settings?.coinDouble.enabled),
      ],
      [
        '【2 仅 QQ 群】',
        n('bind') + ' SteamID（17位）',
        n('direct') + ' 查看直连地址',
        n('profile') + ' 查看个人资料',
        n('logout') + ' 让自己的角色下线',
        n('coin-transfer') + ' @玩家 金额（也可用 SteamID）',
        n('coin-rob') + ' @玩家' + disabled(settings?.coinRob.enabled),
      ],
      [
        '【3 仅游戏内 · 商店】',
        cmd('Help', 'shophelp') + ' 商店帮助',
        cmd('Points', 'points') + ' 查余额',
        cmd('Shop', 'shop') + ' [页码] 浏览商品',
        cmd('ShopFind', 'shopfind') + ' 关键词',
        cmd('Buy', 'buy') + ' 商品编号或Key 数量',
        cmd('Trade', 'trade') + " '角色名' 金额" + tradeNote,
        cmd('Kit', 'kit') + ' [礼包Key] 列表或领取',
        cmd('BuyKit', 'buykit') + ' 礼包Key 数量',
        cmd('ShopSell', 'shopsell') + ' [页码] 查看回收',
        cmd('Sell', 'sell') + ' 回收Key 数量',
      ],
      [
        '【4 仅游戏内 · 快递和角色】',
        '/寄快递 元素 数量 或 /寄快递 碎片 数量',
        '/查快递 查看本人最近10件待取寄件',
        '/取快递 四位邮寄码（任何人持码可取，请勿公开）',
        (suicide ? aliases(suicide.aliases, '/') : '/kill、/zs、/自杀') +
          ' 自杀' +
          (suicide?.enabled && price
            ? '（普通 ' +
              price.normal +
              '，手铐 ' +
              price.handcuffed +
              '，诺格林 ' +
              price.noglin +
              ' 金币' +
              (suicide.requirePermission ? '，需权限' : '') +
              '）'
            : '（未开启）'),
        '/chili 查辣椒汤加成',
        '/tpstatus 查部落保护和最近攻击（V2）',
        '游戏指令以当前地图已加载的插件为准。',
      ],
    ].map((lines) => lines.join('\n'));
  }
  if (page && !/^[1-4]$/.test(page)) return '发送 帮助 查看全部，或用 帮助 1 至 帮助 4 分页查看。';
  const render = (all: boolean) => {
    const parts = sections(all);
    return page ? parts[Number(page) - 1]! : parts.join('\n');
  };
  const full = render(true);
  if (full.length <= 1000) return full;
  const short = render(false);
  return short.length <= 1000
    ? short
    : '指令名称较长，请分页查看。帮助 1 通用，帮助 2 群聊，帮助 3 商店，帮助 4 快递和角色。游戏内请加 /。';
}
