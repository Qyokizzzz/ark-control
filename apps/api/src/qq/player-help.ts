import { defaultPlayerCommandAliases, playerCommandName, shopRecord } from '@ark-control/common';
import type { Json, PlayerLinkSettings } from '@ark-control/common';
import type { Connection, Database } from '@/infrastructure';

export const isHelp = (word: string) => playerCommandName(word) === '帮助';

export async function playerHelp(
  db: Database,
  connection: Connection,
  scopeId: string,
  settings: PlayerLinkSettings | null,
  channel: 'game' | 'qq',
) {
  const publication = (await db.get('shop-publications', scopeId, connection))?.publicationId;
  const shop = publication ? await db.get('shop-history', publication, connection) : null;
  return formatHelp(settings, channel, shop?.scopeId === scopeId ? shop.config : undefined);
}

export function formatHelp(
  settings: PlayerLinkSettings | null,
  channel: 'game' | 'qq',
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
  const cooldown = (minutes: number) => (minutes ? '（冷却 ' + minutes + ' 分钟）' : '');
  const game = channel === 'game';
  const prefix = game ? '/' : '';
  const steam = '76561198012345678';
  const exampleKey = (section: string, fallback: string, paid = false) => {
    const list = shopRecord(config?.[section]);
    return (
      Object.keys(list).find((key) => !paid || Number(shopRecord(list[key]).Price) > 0) ?? fallback
    );
  };
  const kit = exampleKey('Kits', '礼包Key');
  const paidKit = exampleKey('Kits', config ? '' : '礼包Key', true);
  const recycle = exampleKey('SellItems', '回收Key');
  const products = shopRecord(config?.ShopItems);
  const product = products.hzshop_phoenix ?? Object.values(products)[0];
  const number = Number(shopRecord(product).ItemNumber) || 1095;
  const trade =
    shopRecord(config?.General).UseOriginalTradeCommandWithUI === true
      ? ''
      : '（ArkShopUI 模式用 SteamID）';
  function render(aliasLimit: number, examples = true) {
    const lines: string[] = [];
    const aliases = (list: string[], slash = prefix) =>
      list
        .slice(0, aliasLimit)
        .map((name) => slash + playerCommandName(name))
        .join(slash ? '、' : '/');
    const n = (kind: keyof typeof names) => aliases(names[kind]);
    const add = (label: string, command: string, args = '', example = '', note = '') => {
      const first = command.split(game || command.startsWith('/') ? '、' : '/')[0];
      const usage = args ? ' ' + args : '';
      const sample = examples && example ? '，例：' + first + ' ' + example : '';
      lines.push('【' + label + '】' + command + usage + sample + note);
    };
    lines.push(game ? '【游戏内指令】' : '【游戏内和 QQ 群通用】（游戏内指令前加 /）');
    add('指令帮助', prefix + '帮助');
    if (settings) {
      add('新手礼包', n('welcome'));
      if (settings.checkInSource === 'fixed' || settings.checkInMultiplier > 0)
        add('每日签到', n('check-in'));
      add(
        '幸运抽奖',
        n('lottery'),
        '',
        '',
        settings.lotteryCostCoins ? '（每次 ' + settings.lotteryCostCoins + ' 金币）' : '',
      );
      add('领取红包', n('red-packet-claim'));
      if (settings.coinDouble.enabled)
        add(
          '金币翻倍',
          n('coin-double'),
          '金额',
          '1000',
          cooldown(settings.coinDouble.cooldownMinutes),
        );
      if (!game) {
        lines.push('\n【仅 QQ 群】');
        add('绑定', n('bind'), '17位 SteamID', steam);
        add('服务器直连', n('direct'));
        add('个人资料', n('profile'));
        add('角色下线', n('logout'));
        add('金币转账', n('coin-transfer'), '@玩家或SteamID 金额', '@张三 1000');
        if (settings.coinRob.enabled)
          add(
            '抢夺金币',
            n('coin-rob'),
            '@玩家',
            '@张三',
            cooldown(settings.coinRob.cooldownMinutes),
          );
      }
    }
    lines.push('\n【仅游戏内 · 商店】');
    add('商店帮助', cmd('Help', 'shophelp'));
    add('金币余额', cmd('Points', 'points'));
    add('浏览商品', cmd('Shop', 'shop'), '[页码]', '2');
    add('搜索商品', cmd('ShopFind', 'shopfind'), '关键词', '凤凰');
    add('购买商品', cmd('Buy', 'buy'), '商品编号或Key 数量', number + ' 1');
    add('金币转账', cmd('Trade', 'trade'), "'角色名' 金额", "'张三' 1000", trade);
    if (!config || Object.keys(shopRecord(config.Kits)).length) {
      add('查看礼包', cmd('Kit', 'kit'));
      add('领取礼包', cmd('Kit', 'kit'), '礼包Key', kit);
      if (paidKit) add('购买礼包', cmd('BuyKit', 'buykit'), '礼包Key 数量', paidKit + ' 1');
    }
    if (!config || Object.keys(shopRecord(config.SellItems)).length) {
      add('查看回收', cmd('ShopSell', 'shopsell'), '[页码]', '2');
      add('回收物品', cmd('Sell', 'sell'), '回收Key 数量', recycle + ' 1');
    }
    lines.push('\n【仅游戏内 · 快递和角色】');
    add('邮寄元素', '/寄快递', '元素 数量', '元素 100');
    add('邮寄碎片', '/寄快递', '碎片 数量', '碎片 1000');
    add('邮寄战利品', '/寄快递', '战利品 名称 数量', '战利品 沙漠泰坦 1');
    add('查询快递', '/查快递', '', '', '（最近10件待取寄件）');
    add('领取快递', '/取快递', '四位邮寄码', 'A3B5', '（任何人持码可取，请勿公开）');
    const suicide = settings?.suicide;
    if (suicide?.enabled) {
      const { normal, handcuffed, noglin } = suicide.prices;
      add(
        '角色自杀',
        aliases(suicide.aliases, '/'),
        '',
        '',
        '（普通 ' +
          normal +
          '，手铐 ' +
          handcuffed +
          '，诺格林 ' +
          noglin +
          ' 金币' +
          (suicide.requirePermission ? '，需权限' : '') +
          '）',
      );
    }
    add('辣椒汤加成', '/chili');
    add('部落保护', '/tpstatus', '', '', '（保护状态和最近攻击）');
    if (examples)
      lines.push(
        '\n' +
          (settings?.courier?.mode === 'fixed'
            ? '每单运费 ' + settings.courier.fixed + ' 金币。'
            : '运费按可购最低单价的 ' +
              (settings?.courier?.percent ?? 50) +
              '% 计算，整单向上取整。') +
          '白名单免运费，黑名单禁寄。部分指令需绑定 SteamID。游戏指令以地图已加载插件为准。',
      );
    return lines.join('\n');
  }
  // 主机助手仅接收 1000 个 UTF-16 代码单元。先减少额外别名，再省略示例。
  for (let limit = 8; limit >= 1; limit--) {
    const text = render(limit);
    if (text.length <= 1000) return text;
  }
  const brief = render(1, false);
  if (brief.length <= 1000) return brief;
  // 极长的自定义指令保留名称和参数。
  return brief.replace(/（[^）]*）/g, '').replace(/^【[^】]+】(?=\S)/gm, '');
}
